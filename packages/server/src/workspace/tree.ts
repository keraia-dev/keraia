// SPDX-License-Identifier: AGPL-3.0-only

// `work/` as it is now, for a person who looks at it. A command may be running, so this list promises less than the one
// before and after a command: a file that changes while it is read has no hash, and nothing fails because of it.

import { createHash } from "node:crypto";
import { type BigIntStats, close, closeSync, fstat, fstatSync, read, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { sha256 } from "@keraia/kernel/core";
import type { WorkFolder } from "@keraia/kernel/workspace";
import type { Sha256, WorkspaceFile } from "../contract/index.ts";
import type { Clock } from "../ports/index.ts";

export const TREE_LIMITS = {
  entries: 20_000,
  /** What a path in an answer may have. */
  pathChars: 1_024,
  /** A clock of a file system may show the same time for two changes so far apart. */
  coarseMs: 2_000,
};

const [readInto, statOf, closeFile] = [promisify(read), promisify(fstat) as (fd: number, options: { bigint: true }) => Promise<BigIntStats>, promisify(close)];
const CHUNK = 1 << 20;
/** Up to this size a file is read at once: a trip through the thread pool takes longer than that. */
const SMALL = 1 << 18;
/** After so much time, or so many files, others have their turn. */
const SLICE = { ms: 10, files: 200 };

const kindOf = (stat: BigIntStats): WorkspaceFile["kind"] => (stat.isFile() ? "file" : stat.isDirectory() ? "directory" : stat.isSymbolicLink() ? "symlink" : "other");
/** Everything that changes with the content. Nobody can set `ctime` back (WORK-17). */
const keyOf = ({ dev, ino, size, mtimeNs, ctimeNs }: BigIntStats): string => [dev, ino, size, mtimeNs, ctimeNs].join(":");

export type TreeFile = Pick<WorkspaceFile, "path" | "kind" | "bytes" | "sha256">;
export interface Tree { files: TreeFile[]; truncated: boolean }

export class WorkTree {
  readonly #folder: WorkFolder;
  readonly #clock: Pick<Clock, "now" | "monotonic" | "turn">;
  readonly #limits: typeof TREE_LIMITS;
  #hashes = new Map<string, Sha256>();
  #running: Promise<Tree> | undefined;

  constructor(folder: WorkFolder, clock: Pick<Clock, "now" | "monotonic" | "turn">, limits: Partial<typeof TREE_LIMITS> = {}) {
    this.#folder = folder;
    this.#clock = clock;
    this.#limits = { ...TREE_LIMITS, ...limits };
  }

  /** Several clients that ask at the same time share one walk. */
  list(): Promise<Tree> {
    return this.#running ??= this.#list().finally(() => { this.#running = undefined; });
  }

  async #list(): Promise<Tree> {
    const { entries, pathChars } = this.#limits;
    const found: { path: string; stat: BigIntStats }[] = [];
    let truncated = false;
    const folders = [""];
    for (let folder = folders.shift(); folder !== undefined && found.length < entries; folder = folders.shift()) {
      for (const { name, stat } of this.#entries(folder)) {
        const path = folder === "" ? name : `${folder}/${name}`;
        if (path.length > pathChars || !path.isWellFormed()) { truncated = true; continue; }
        found.push({ path, stat });
        if (stat.isDirectory()) folders.push(path);
      }
      await this.#clock.turn();
    }
    if (folders.length > 0 || found.length > entries) truncated = true;
    const files: TreeFile[] = [];
    const hashes = new Map<string, Sha256>();
    let begun = this.#clock.monotonic();
    for (const { path, stat } of found.sort((a, b) => (a.path < b.path ? -1 : 1)).slice(0, entries)) {
      if (!stat.isFile()) { files.push({ path, kind: kindOf(stat) }); continue; }
      const hash = this.#hashes.get(keyOf(stat)) ?? await this.#hash(path, stat);
      if (hash && !this.#isFresh(stat)) hashes.set(keyOf(stat), hash);
      files.push({ path, kind: "file", bytes: Number(stat.size), ...(hash && { sha256: hash }) });
      if (files.length % SLICE.files > 0 && this.#clock.monotonic() - begun < SLICE.ms) continue;
      await this.#clock.turn();
      begun = this.#clock.monotonic();
    }
    // Only of files that are still there.
    this.#hashes = hashes;
    return { files, truncated };
  }

  /** Changed so lately that another change might not show in its times. */
  #isFresh = ({ ctimeNs }: BigIntStats): boolean => this.#clock.now() - Number(ctimeNs / 1_000_000n) < this.#limits.coarseMs;

  #entries(folder: string): { name: string; stat: BigIntStats }[] {
    try {
      return this.#folder.entries(folder);
    } catch {
      // It has gone, or something else is in its place.
      return [];
    }
  }

  async #hash(path: string, listed: BigIntStats): Promise<Sha256 | undefined> {
    let opened: ReturnType<WorkFolder["open"]>;
    try {
      opened = this.#folder.open(path, { fromList: true });
    } catch {
      return undefined;
    }
    if (!opened) return undefined;
    const { fd, stat } = opened;
    if (stat.size <= SMALL) {
      try {
        const bytes = readFileSync(fd);
        return keyOf(stat) === keyOf(listed) && keyOf(fstatSync(fd, { bigint: true })) === keyOf(stat) ? sha256(bytes) : undefined;
      } catch {
        return undefined;
      } finally {
        closeSync(fd);
      }
    }
    try {
      if (keyOf(stat) !== keyOf(listed)) return undefined;
      const hash = createHash("sha256");
      const buffer = Buffer.allocUnsafe(Math.min(CHUNK, Number(stat.size) + 1));
      for (;;) {
        const { bytesRead } = await readInto(fd, buffer, 0, buffer.length, null);
        if (bytesRead === 0) break;
        hash.update(buffer.subarray(0, bytesRead));
      }
      return keyOf(await statOf(fd, { bigint: true })) === keyOf(stat) ? `sha256:${hash.digest("hex")}` : undefined;
    } catch {
      return undefined;
    } finally {
      await closeFile(fd);
    }
  }
}
