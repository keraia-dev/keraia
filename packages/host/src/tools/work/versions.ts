// SPDX-License-Identifier: AGPL-3.0-only

// Between the files of `work/` and what the ledger says of them. Events name a version only by a salted blob, lists of
// files only by the plain hash of the content. Here the two are brought together.

import { sha256 } from "@keraia/kernel/core";
import { type WorkFolder, workHistory } from "@keraia/kernel/workspace";
import type { BlobRef, Sha256, Ulid, WorkChange, WorkManifest } from "@keraia/schema";
import type { HostPorts } from "../../ports.ts";

/** What one event says of changed files. Beyond that it counts them; the list of files has them all (WORK-17). */
export const CHANGE_LIMITS = {
  changes: 2_000,
  /** Of the names together: a line of the ledger holds 4 MiB. */
  nameBytes: 1 << 20,
  /** Of one file. A larger one has no history. */
  fileBytes: 32 << 20,
  contentBytes: 256 << 20,
};
export type ChangeLimits = typeof CHANGE_LIMITS;

export interface Changes { changes: WorkChange[]; changesOmitted?: number }
/** `work/` as it was found, against what the ledger had said until event `seq`. */
export interface Look extends Changes { seq: number; manifest: BlobRef; isNew: boolean; open?: { run: Ulid; session?: Ulid } }

interface Known { seq: number; open: Look["open"]; hasList: boolean; files: Map<string, Sha256>; blobs: Map<string, BlobRef | null> }

const WORK = { class: "work" } as const;

export class Versions {
  readonly #ports: Pick<HostPorts, "journal" | "blobs" | "clock">;
  readonly #folder: WorkFolder;
  readonly #limits: ChangeLimits;
  /** Plain hashes of stored contents, by the name of the blob. */
  readonly #contents = new Map<Sha256, Sha256>();
  /** The last list that was read or stored. A list is kept once as long as nothing changes. */
  #list: { ref: BlobRef; json: string } | undefined;

  constructor(ports: Pick<HostPorts, "journal" | "blobs" | "clock">, folder: WorkFolder, limits: ChangeLimits = CHANGE_LIMITS) {
    this.#ports = ports;
    this.#folder = folder;
    this.#limits = limits;
  }

  async store(content: Uint8Array, hash: Sha256 = sha256(content)): Promise<BlobRef> {
    const blob = await this.#ports.blobs.store(content, WORK);
    this.#contents.set(blob.sha256, hash);
    return blob;
  }

  /** The hash of the content without the salt; `undefined` if the blob is lost. */
  async contentOf(blob: BlobRef): Promise<Sha256 | undefined> {
    const known = this.#contents.get(blob.sha256);
    if (known) return known;
    const content = await this.#ports.blobs.read(blob).catch(() => undefined);
    if (!content) return undefined;
    const hash = sha256(content);
    this.#contents.set(blob.sha256, hash);
    return hash;
  }

  /** The blob of a version that the ledger has already, or a new one. */
  async keep(path: string, content: Uint8Array, hash: Sha256): Promise<BlobRef> {
    const last = this.#ports.journal.read((state) => state.of(workHistory).files.get(path)?.at(-1)?.blob);
    return last && await this.contentOf(last) === hash ? last : this.store(content, hash);
  }

  async list(manifest: WorkManifest): Promise<BlobRef> {
    const json = JSON.stringify(manifest);
    if (this.#list?.json !== json) this.#list = { ref: await this.#ports.blobs.store(json, WORK), json };
    return this.#list.ref;
  }

  /** The content of every file, if nobody has touched `work/` since the last event about it. */
  async expected(): Promise<ReadonlyMap<string, Sha256>> { return (await this.#known()).files; }

  /** Compares `work/` with what the ledger says. */
  async look(manifest: WorkManifest): Promise<Look> {
    const { seq, open, hasList, files, blobs } = await this.#known();
    const changes = await this.changes(files, manifest, { blobs });
    return { ...changes, seq, manifest: await this.list(manifest), isNew: changes.changes.length > 0 || changes.changesOmitted !== undefined || open !== undefined || (!hasList && manifest.length > 0), ...(open && { open }) };
  }

  /**
   * What differs between two states of `work/`, of which the later one is on the disk. `blobs` are the recorded versions.
   * With `store: false` no content is stored and every change that would need one is only counted.
   */
  async changes(before: ReadonlyMap<string, Sha256>, after: WorkManifest, { blobs = this.#recorded(), store = true }: { blobs?: ReadonlyMap<string, BlobRef | null>; store?: boolean } = {}): Promise<Changes> {
    const changes: WorkChange[] = [];
    let [omitted, names, contents] = [0, 0, 0];
    const now = new Map(after.map((file) => [file.path, file]));
    for (const path of [...new Set([...before.keys(), ...now.keys()])].sort()) {
      const [old, file] = [before.get(path), now.get(path)];
      if (old === file?.sha256) continue;
      names += Buffer.byteLength(JSON.stringify(path));
      contents += file?.bytes ?? 0;
      const { changes: most, nameBytes, fileBytes, contentBytes } = this.#limits;
      const change = (store || !file) && changes.length < most && names <= nameBytes && contents <= contentBytes && (file?.bytes ?? 0) <= fileBytes ? await this.#change(path, old, file?.sha256, blobs.get(path) ?? null) : undefined;
      if (change) changes.push(change);
      else omitted++;
    }
    return { changes, ...(omitted > 0 && { changesOmitted: omitted }) };
  }

  /** `undefined` if the content of one side is not known any more: an event does not say what it cannot show. */
  async #change(path: string, old: Sha256 | undefined, now: Sha256 | undefined, last: BlobRef | null): Promise<WorkChange | undefined> {
    if (old !== undefined && (!last || await this.contentOf(last) !== old)) return undefined;
    let after: BlobRef | null = null;
    if (now !== undefined) {
      const file = this.#read(path);
      if (file?.sha256 !== now) return undefined;
      after = await this.store(file.bytes, now);
      await this.#ports.clock.turn();
    }
    return { path, before: old === undefined ? null : last, after };
  }

  #read(path: string) {
    try {
      return this.#folder.read(path, this.#limits.fileBytes, { fromList: true });
    } catch {
      // Not the file of the list any more. The next look finds what it is now.
      return undefined;
    }
  }

  #recorded(): Map<string, BlobRef | null> {
    return this.#ports.journal.read((state) => new Map([...state.of(workHistory).files].map(([path, versions]) => [path, versions.at(-1)!.blob])));
  }

  /** What `work/` has to look like if nobody has touched it since. */
  async #known(): Promise<Known> {
    const { seq, open, manifest, written } = this.#ports.journal.read((state) => {
      const { seq, open, manifest, written } = state.of(workHistory);
      return { seq, open: open && { ...open }, manifest, written: [...written] };
    });
    const blobs = this.#recorded();
    const files = new Map<string, Sha256>();
    const list = manifest && await this.#listed(manifest).catch(() => undefined);
    if (list) for (const { path, sha256 } of JSON.parse(list) as WorkManifest) files.set(path, sha256);
    // If the stored list is lost, the recorded versions say almost the same.
    for (const [path, blob] of list ? written.map(({ path, blob }) => [path, blob] as const) : blobs) {
      const hash = blob && await this.contentOf(blob);
      if (hash) files.set(path, hash);
    }
    return { seq, open, hasList: list !== undefined, files, blobs };
  }

  async #listed(ref: BlobRef): Promise<string> {
    if (this.#list?.ref.sha256 !== ref.sha256) this.#list = { ref, json: new TextDecoder().decode(await this.#ports.blobs.read(ref)) };
    return this.#list.json;
  }
}
