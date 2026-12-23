// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { type BlobClass, type BlobLabel, BlobRef, SALTED_CLASSES, type Sha256, assertValid } from "@keraia/schema";
import { discard, syncDirectory, writeFileDurably } from "./files.ts";
import { sha256 } from "./hash.ts";
import { jcs } from "./jcs.ts";
import { type Runtime, systemRuntime } from "./runtime.ts";

const SALT_BYTES = 16;
const isSalted = (kind: BlobClass): boolean => (SALTED_CLASSES as readonly string[]).includes(kind);

/** A `BlobRef`, or its two parts that say where the bytes are and whether they begin with a salt. */
export type BlobAddress = { readonly sha256: Sha256; readonly class: BlobClass };

export class BlobError extends Error {
  readonly code: "missing" | "corrupt" | "invalid";

  constructor(code: BlobError["code"], message: string) {
    super(message);
    this.name = "BlobError";
    this.code = code;
  }
}

/**
 * Content-addressed store: `<dir>/sha256/<2 hex>/<62 hex>`. The hash is always computed here, never taken from a caller.
 *
 * Private classes are stored as 16 random bytes followed by the content, and the hash covers both. The hash
 * then says nothing about a short text, and the salt becomes known only together with the content.
 */
export class BlobStore {
  readonly #dir: string;
  readonly #runtime: Pick<Runtime, "random" | "sync">;
  /** Folders whose names have been synced since this store was made. */
  readonly #known = new Set<string>();

  constructor(dir: string, runtime: Pick<Runtime, "random" | "sync"> = systemRuntime) {
    this.#dir = dir;
    this.#runtime = runtime;
  }

  path(hash: Sha256): string {
    if (!/^sha256:[0-9a-f]{64}$/.test(hash)) throw new BlobError("invalid", `not a sha256 reference: ${JSON.stringify(hash)}`);
    return join(this.#dir, "sha256", hash.slice(7, 9), hash.slice(9));
  }

  has(hash: Sha256): boolean {
    return statSync(this.path(hash), { throwIfNoEntry: false })?.isFile() ?? false;
  }

  put(content: string | Uint8Array, label: BlobLabel): BlobRef {
    const stored = isSalted(label.class) ? Buffer.concat([this.#runtime.random(SALT_BYTES), Buffer.from(content as Uint8Array)]) : content;
    const ref = { sha256: sha256(stored), ...label } as BlobRef;
    assertValid(BlobRef, ref, "blob reference");
    const path = this.path(ref.sha256);
    const exists = this.#holds(ref.sha256);
    this.#prepare(dirname(path));
    try {
      // Whoever wrote it may have died before the name was synced, and the caller is about to rely on it.
      if (exists) syncDirectory(dirname(path), this.#runtime.sync);
      else writeFileDurably(path, stored, this.#runtime.sync);
    } catch (error) {
      // A name whose sync has failed must not count next time: another sync would succeed without it.
      if (!exists) discard(path);
      throw error;
    }
    return ref;
  }

  /**
   * Makes the folder of a blob, but never the folder the store lies in: a project that was moved or deleted must not
   * come back in part. The first use syncs the names of folders that are there, for the same reason as above.
   */
  #prepare(shard: string): void {
    for (const dir of [this.#dir, dirname(shard), shard]) {
      if (this.#known.has(dir)) continue;
      if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
      syncDirectory(dirname(dir), this.#runtime.sync);
      this.#known.add(dir);
    }
  }

  /** Stores the canonical form, so equal values share one blob, unless the class is a private one. */
  putJson(value: unknown, label: BlobLabel): BlobRef {
    return this.put(jcs(value), label);
  }

  /** The content without its salt. The class is needed because the bytes do not tell whether they begin with one. */
  get(blob: BlobAddress): Uint8Array {
    const stored = this.#read(blob.sha256);
    if (!isSalted(blob.class)) return stored;
    if (stored.length < SALT_BYTES) throw new BlobError("corrupt", `blob ${blob.sha256} is shorter than the salt of its class`);
    return stored.subarray(SALT_BYTES);
  }

  getText(blob: BlobAddress): string {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(this.get(blob));
  }

  getJson(blob: BlobAddress): unknown {
    return JSON.parse(this.getText(blob));
  }

  #read(hash: Sha256): Uint8Array {
    let bytes: Buffer;
    try {
      bytes = readFileSync(this.path(hash));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new BlobError("missing", `blob ${hash} is not in the store`);
      throw error;
    }
    if (sha256(bytes) !== hash) throw new BlobError("corrupt", `blob ${hash} does not match its hash`);
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  /** An existing file counts only if its content is right; a damaged one gets replaced. */
  #holds(hash: Sha256): boolean {
    try {
      this.#read(hash);
      return true;
    } catch (error) {
      if (error instanceof BlobError && error.code !== "invalid") return false;
      throw error;
    }
  }
}
