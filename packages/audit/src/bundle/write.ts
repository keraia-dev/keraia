// SPDX-License-Identifier: AGPL-3.0-only

import { type Hash, createHash, randomUUID } from "node:crypto";
import { closeSync, constants, copyFileSync, existsSync, linkSync, lstatSync, openSync, readFileSync, renameSync } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { crc32 } from "node:zlib";
import type { Sha256 } from "@keraia/schema";
import { BlobStore, type Runtime, discard, sha256, syncDirectory, systemRuntime } from "@keraia/kernel/core";
import { type ArchiveEntry, centralHeader, endRecord, localHeader } from "./archive.ts";
import type { BagFile } from "./bag.ts";
import { BundleError } from "./error.ts";
import { Pace } from "./limits.ts";
import { type BundlePlan, type Origin, storeOf, topOf } from "./plan.ts";

export interface WrittenBundle { readonly sha256: Sha256; readonly bytes: number }
export interface WriteOptions { readonly signal?: AbortSignal; readonly sync?: Runtime["sync"]; readonly onProgress?: (bytes: number) => void }

const PIECE = 1024 * 1024;

/**
 * Writes the archive to `file`, which must not exist, and syncs it. Blobs are streamed and hashed on the way; one whose
 * hash is wrong ends it with `blob_corrupt`. After an error or an abort the file is removed.
 */
export async function writeBundle(plan: BundlePlan, file: string, { signal, sync = systemRuntime.sync, onProgress }: WriteOptions = {}): Promise<WrittenBundle> {
  const project = storeOf(plan);
  signal?.throwIfAborted();
  const out = await open(file, "wx", 0o600).catch((error: NodeJS.ErrnoException) => { throw error.code === "EEXIST" ? new BundleError("exists", `${file} is there already`, [file]) : error; });
  try {
    const archive = new Archive(out, new Pace(signal), onProgress);
    for (const planned of plan.files) await archive.add(`${topOf(plan.file)}/${planned.path}`, planned, sourceOf(project.origins.get(planned.path)!, project.store));
    const written = await archive.end();
    if (written.bytes !== plan.bytes) throw new Error(`the archive has ${written.bytes} bytes instead of ${plan.bytes}`);
    sync(out.fd);
    await out.close();
    syncDirectory(dirname(file), sync);
    return written;
  } catch (error) {
    await out.close().catch(() => {});
    discard(file);
    throw error;
  }
}

type Source = () => AsyncIterable<string | Uint8Array> | Iterable<string | Uint8Array>;
const sourceOf = (origin: Origin, store: BlobStore): Source => ("made" in origin ? origin.made : () => piecesOf(store.path(origin.blob), origin.blob));

async function* piecesOf(path: string, hash: Sha256): AsyncGenerator<Uint8Array> {
  const file = await open(path, "r").catch((error: NodeJS.ErrnoException) => { throw error.code === "ENOENT" ? new BundleError("blob_missing", `blob ${hash} is not in the store any more`, [hash]) : error; });
  try {
    for (;;) {
      const { bytesRead, buffer } = await file.read(Buffer.allocUnsafe(PIECE), 0, PIECE);
      if (bytesRead === 0) return;
      yield buffer.subarray(0, bytesRead);
    }
  } finally {
    await file.close();
  }
}

/** One archive on its way to the disk. The headers name the CRC-32 of a content that comes behind them, so a long content is read once more before. */
class Archive {
  readonly #out: FileHandle;
  readonly #pace: Pace;
  readonly #hash: Hash = createHash("sha256");
  readonly #onProgress: ((bytes: number) => void) | undefined;
  readonly #entries: { entry: ArchiveEntry; offset: number }[] = [];
  #held: Uint8Array[] = [];
  #heldBytes = 0;
  #size = 0;

  constructor(out: FileHandle, pace: Pace, onProgress?: (bytes: number) => void) {
    this.#out = out;
    this.#pace = pace;
    this.#onProgress = onProgress;
  }

  async add(name: string, planned: BagFile, source: Source): Promise<void> {
    const parts: Uint8Array[] = [];
    let [crc, bytes, isHeld] = [0, 0, true];
    const hash = createHash("sha256");
    for await (const part of source()) {
      const piece = typeof part === "string" ? Buffer.from(part) : part;
      hash.update(piece);
      crc = crc32(piece, crc);
      bytes += piece.length;
      if (isHeld && bytes <= 4 * PIECE) parts.push(piece);
      else [isHeld, parts.length] = [false, 0];
      await this.#pace.step();
    }
    if (bytes !== planned.bytes || `sha256:${hash.digest("hex")}` !== planned.sha256) throw changed(planned);
    const entry = { name, bytes, crc };
    this.#entries.push({ entry, offset: this.#size });
    await this.#write(localHeader(entry));
    if (isHeld) for (const part of parts) await this.#write(part);
    else {
      let again = 0;
      for await (const part of source()) {
        const piece = typeof part === "string" ? Buffer.from(part) : part;
        again = crc32(piece, again);
        bytes -= piece.length;
        if (bytes < 0) throw changed(planned);
        await this.#write(piece);
        await this.#pace.step();
      }
      if (bytes !== 0 || again !== crc) throw changed(planned);
    }
  }

  async end(): Promise<WrittenBundle> {
    const start = this.#size;
    for (const { entry, offset } of this.#entries) await this.#write(centralHeader(entry, offset));
    await this.#write(endRecord(this.#entries.length, this.#size - start, start));
    await this.#flush();
    return { sha256: `sha256:${this.#hash.digest("hex")}`, bytes: this.#size };
  }

  /** Small pieces go to the disk together. */
  async #write(bytes: Uint8Array): Promise<void> {
    this.#held.push(bytes);
    this.#heldBytes += bytes.length;
    this.#size += bytes.length;
    if (this.#heldBytes >= PIECE) await this.#flush();
  }

  async #flush(): Promise<void> {
    const bytes = Buffer.concat(this.#held);
    [this.#held, this.#heldBytes] = [[], 0];
    this.#hash.update(bytes);
    for (let done = 0; done < bytes.length;) done += (await this.#out.write(bytes, done, bytes.length - done)).bytesWritten;
    await this.#pace.step();
    this.#onProgress?.(this.#size);
  }
}

const changed = ({ path, sha256: hash }: BagFile): BundleError => (path.startsWith("data/blobs/")
  ? new BundleError("blob_corrupt", `blob ${hash} does not match its hash`, [hash]) : new BundleError("blob_corrupt", `${path} is not what was planned`, [path]));

/** Without hard links nobody can give a name only if it is free, so the look before it has to do. */
const NO_LINKS: ReadonlySet<string | undefined> = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK", "EXDEV", "EACCES"]);

/** Gives a written and verified file its final name without ever replacing another one. `same`: a file with these bytes was there already. */
export function publishBundle(file: string, to: string, { sync = systemRuntime.sync }: { readonly sync?: Runtime["sync"] } = {}): "published" | "same" {
  let near: string | undefined;
  try {
    if (!tryLink(file, to)) {
      // On another disk, or on one without hard links: first a copy under a name of its own next to the final one.
      near = join(dirname(to), `.tmp-${randomUUID()}`);
      copyFileSync(file, near, constants.COPYFILE_EXCL);
      const fd = openSync(near, "r+");
      try { sync(fd); } finally { closeSync(fd); }
      if (!tryLink(near, to)) {
        if (existsSync(to)) throw Object.assign(new Error(to), { code: "EEXIST" });
        renameSync(near, to);
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!lstatSync(to).isFile() || !isEqual(file, to)) throw new BundleError("exists", `another file has the name ${basename(to)}`, [to]);
    discard(file);
    return "same";
  } finally {
    if (near) discard(near);
  }
  syncDirectory(dirname(to), sync);
  discard(file);
  return "published";
}

function tryLink(from: string, to: string): boolean {
  try {
    linkSync(from, to);
    return true;
  } catch (error) {
    if (NO_LINKS.has((error as NodeJS.ErrnoException).code)) return false;
    throw error;
  }
}

const isEqual = (a: string, b: string): boolean => lstatSync(a).size === lstatSync(b).size && sha256(readFileSync(a)) === sha256(readFileSync(b));
