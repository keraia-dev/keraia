// SPDX-License-Identifier: AGPL-3.0-only

// A drive with a cache, behind the two seams that reach the disk. The real files are the cache, and here is what a power
// cut would leave: a content or a name is on the platter only after a sync that succeeded. After a failed sync the system
// takes the pages for clean, so the next sync succeeds without them (fact 7 of the catalogue, assumed there).

import { fstatSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { LedgerIo } from "@keraia/kernel/core";
import type { DurableSync } from "../../src/writer/sync.ts";
import { type TestSeams, testSeams } from "../support/seams.ts";

/** Below `.keraia/`, but not of interest to a power cut: gone, or made again at the next start. */
const IGNORED = /^(run|log|index|tmp|command\.key|ledger\.lock.*)$/;
/** Smaller than a sector, so it is there or not, never in part. */
const SECTOR = 512;

type Id = string;
type Names = ReadonlyMap<string, Id>;
interface Tree { readonly root: Id; readonly files: ReadonlyMap<Id, Buffer>; readonly folders: ReadonlyMap<Id, Names> }
type Range = readonly [from: number, to: number];

/** Not the inode number alone: it may be given to another file. */
const idOf = ({ ino, birthtimeNs }: { ino: bigint; birthtimeNs: bigint }): Id => `${ino}/${birthtimeNs}`;

function scan(folder: string): Tree {
  const files = new Map<Id, Buffer>();
  const folders = new Map<Id, Map<string, Id>>();
  const walk = (path: string): Id => {
    const stat = lstatSync(path, { bigint: true });
    const id = idOf(stat);
    if (stat.isDirectory()) folders.set(id, new Map(readdirSync(path).filter((name) => !IGNORED.test(name)).map((name) => [name, walk(join(path, name))])));
    else files.set(id, readFileSync(path));
    return id;
  };
  return { root: walk(folder), files, folders };
}

/** Writes the tree into a new folder. A file whose name arrived before its content is empty. */
export function materialize({ root, files, folders }: Tree, folder: string): void {
  const write = (id: Id, path: string): void => {
    const names = folders.get(id);
    if (!names) return writeFileSync(path, files.get(id) ?? "");
    mkdirSync(path, { recursive: true });
    for (const [name, child] of names) write(child, join(path, name));
  };
  write(root, folder);
}

const without = (ranges: readonly Range[], [from, to]: Range): Range[] =>
  ranges.flatMap(([a, b]): Range[] => [[a, Math.min(b, from)], [Math.max(a, to), b]]).filter(([a, b]) => a < b);

export class FakeDisk implements DurableSync {
  readonly durability = "device";
  readonly #folder: string;
  #platter: { root: Id; files: Map<Id, Buffer>; folders: Map<Id, Names> };
  /** What no later sync will bring to the platter, because an earlier one has failed. */
  readonly #lostBytes = new Map<Id, Range[]>();
  readonly #lostNames = new Set<string>();
  #failure = false;
  /** Called before each sync takes effect: at that moment most is still open. */
  onMoment: () => void = () => {};

  /** Everything that is in the folder now is on the platter. */
  constructor(folder: string) {
    this.#folder = folder;
    const { root, files, folders } = scan(folder);
    this.#platter = { root, files: new Map(files), folders: new Map(folders) };
  }

  failNext(): void { this.#failure = true; }

  /** As a property, because it is passed on as a function. */
  readonly sync = (fd: number): void => {
    this.onMoment();
    const id = idOf(fstatSync(fd, { bigint: true }));
    const now = scan(this.#folder);
    const [content, names] = [now.files.get(id), now.folders.get(id)];
    const failed = this.#failure;
    this.#failure = false;
    if (failed) {
      if (content) this.#lostBytes.set(id, [...(this.#lostBytes.get(id) ?? []), changed(this.#platter.files.get(id), content)]);
      for (const [name, child] of names ?? []) if (this.#platter.folders.get(id)?.get(name) !== child) this.#lostNames.add(`${id}/${name}/${child}`);
      throw Object.assign(new Error("injected"), { code: "EIO" });
    }
    if (content) this.#platter.files.set(id, this.#reachable(id, content));
    if (names) this.#platter.folders.set(id, this.#remembered(id, names));
  };

  readonly io: LedgerIo = {
    write: (fd, bytes, position) => {
      for (let done = 0; done < bytes.length;) done += writeSync(fd, bytes, done, bytes.length - done, position + done);
      const id = idOf(fstatSync(fd, { bigint: true }));
      this.#lostBytes.set(id, without(this.#lostBytes.get(id) ?? [], [position, position + bytes.length]));
    },
    head: (fd, bytes) => this.io.write(fd, bytes, 0),
  };

  /** What is left when the power fails now and nothing else had reached the platter. */
  get platter(): Tree { return this.#platter; }

  /**
   * Everything a power cut may leave now: each change that was not synced is there or not, independent of the others,
   * and a long content may be there in part.
   */
  *states(): Generator<Tree> {
    const now = scan(this.#folder);
    const choices: ((tree: { files: Map<Id, Buffer>; folders: Map<Id, Map<string, Id>> }) => void)[][] = [];
    for (const [id, content] of now.files) {
      const [before, after] = [this.#platter.files.get(id), this.#reachable(id, content)];
      if (before?.equals(after)) continue;
      const [from] = changed(before, after);
      // In the middle, and after the first line, where nothing looks torn.
      const cuts = after.length - from > SECTOR || !before ? [from + ((after.length - from) >> 1), after.indexOf(10, from) + 1].filter((end) => end > from && end < after.length) : [];
      choices.push([() => {}, ...[after.length, ...cuts].map((end) => (tree: { files: Map<Id, Buffer> }) => { tree.files.set(id, after.subarray(0, end)); })]);
    }
    for (const [id, names] of now.folders) {
      const [before, after] = [this.#platter.folders.get(id) ?? new Map<string, Id>(), this.#remembered(id, names)];
      for (const name of new Set([...before.keys(), ...after.keys()])) {
        const child = after.get(name);
        if (before.get(name) === child) continue;
        choices.push([() => {}, (tree) => {
          const changedNames = tree.folders.get(id) ?? new Map<string, Id>();
          tree.folders.set(id, changedNames);
          if (child) changedNames.set(name, child);
          else changedNames.delete(name);
        }]);
      }
    }
    const count = choices.reduce((product, options) => product * options.length, 1);
    if (count > 5_000) throw new Error(`${count} states: too much is not synced`);
    for (let number = 0; number < count; number++) {
      // Folders that are not on the platter are still folders: their name alone says so.
      const folders = new Map([...now.folders.keys(), ...this.#platter.folders.keys()].map((id) => [id, new Map(this.#platter.folders.get(id))]));
      const tree = { root: this.#platter.root, files: new Map(this.#platter.files), folders };
      let rest = number;
      for (const options of choices) {
        options[rest % options.length]!(tree);
        rest = Math.floor(rest / options.length);
      }
      yield tree;
    }
  }

  /** The content as a sync would bring it to the platter: without the parts it takes for clean. */
  #reachable(id: Id, content: Buffer): Buffer {
    const result = Buffer.from(content);
    const before = this.#platter.files.get(id) ?? Buffer.alloc(0);
    let end = content.length;
    for (const [from, to] of this.#lostBytes.get(id) ?? []) {
      result.fill(0, from, to);
      before.copy(result, from, from, Math.min(to, before.length));
      if (to >= end) end = Math.max(from, Math.min(before.length, content.length));
    }
    return result.subarray(0, end);
  }

  #remembered(id: Id, names: Names): Map<string, Id> {
    return new Map([...names].filter(([name, child]) => !this.#lostNames.has(`${id}/${name}/${child}`)));
  }
}

/** From the first byte that differs to the end. */
function changed(before: Buffer | undefined, after: Buffer): Range {
  let from = 0;
  while (before && from < before.length && from < after.length && before[from] === after[from]) from++;
  return [from, after.length];
}

/** The seams of a test with this disk behind them. */
export function diskSeams(disk: FakeDisk, seed: string): TestSeams {
  return { ...testSeams(seed), io: disk.io, sync: disk as unknown as TestSeams["sync"] };
}
