// SPDX-License-Identifier: AGPL-3.0-only

import type { BlobRef, Sha256 } from "@keraia/schema";
import { type BlobReader, isPrivate } from "../bundle/blobs.ts";
import { blobPath } from "../bundle/files.ts";
import { sha256 } from "@keraia/kernel/core";
import type { ReadText } from "@keraia/kernel/document";
import type { Container } from "./container.ts";

const SALT_BYTES = 16;
const LARGEST_WORK_FILE = 64 * 1024 * 1024;
/** Characters of decoded texts. */
const MOST_KEPT = 128 * 1024 * 1024;
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
type Address = Pick<BlobRef, "sha256" | "class">;

/** The blobs of a bundle as the checks read them: without salts, and `undefined` for what is not there. What a reader has himself counts like a blob of the bundle, but not for the bundle. */
export class Texts implements BlobReader {
  readonly #container: Container;
  /** Copies of the reader, by hash. */
  readonly own = new Map<Sha256, Uint8Array>();
  /** Files of a build that were made again. */
  readonly repeated = new Set<Sha256>();
  readonly #texts = new Map<string, string | Error>();
  #length = 0;

  constructor(container: Container) {
    this.#container = container;
  }

  // ---- of the bundle, for the files that are made of it ----

  size(hash: Sha256): number | undefined {
    const found = this.#container.read.get(`data/${blobPath(hash)}`);
    return found?.sha256 === hash ? found.bytes : undefined;
  }
  read(hash: Sha256): Uint8Array {
    if (this.size(hash) === undefined) throw new Error(`blob ${hash} is not in the bundle`);
    return this.#container.content(`data/${blobPath(hash)}`);
  }

  // ---- for the checks ----

  bytes(ref: Address): Uint8Array | undefined {
    const stored = this.size(ref.sha256) === undefined ? this.own.get(ref.sha256) : this.read(ref.sha256);
    return stored && isPrivate(ref) ? stored.subarray(SALT_BYTES) : stored;
  }

  /** Throws for bytes that are no text: they are not what the kernel stores there. */
  readonly text: ReadText = (ref) => {
    const key = `${ref.class} ${ref.sha256}`;
    let known = this.#texts.get(key);
    if (known === undefined) {
      // No check looks for a number in a file of the work area of more than four million characters.
      if (ref.class === "work" && (this.size(ref.sha256) ?? 0) > LARGEST_WORK_FILE) throw new TypeError(`blob ${ref.sha256} is too long`);
      const bytes = this.bytes(ref);
      if (!bytes) return undefined;
      try { known = UTF8.decode(bytes); } catch { known = new TypeError(`blob ${ref.sha256} is no text`); }
      this.#keep(key, known);
    }
    if (typeof known !== "string") throw known;
    return known;
  };

  /** The same texts are asked for again and again, but there may be more of them than memory: the oldest go first. */
  #keep(key: string, text: string | Error): void {
    this.#texts.set(key, text);
    this.#length += text instanceof Error ? 0 : text.length;
    for (const [oldest, { length }] of this.#texts as Map<string, { length?: number }>) {
      if (this.#length <= MOST_KEPT) return;
      this.#texts.delete(oldest);
      this.#length -= length ?? 0;
    }
  }

  /** `undefined` also for what is no JSON: a check that needs it cannot come out. */
  json(ref: Address): unknown {
    try {
      const text = this.text(ref);
      return text === undefined ? undefined : JSON.parse(text);
    } catch {
      return undefined;
    }
  }

  /** Hash of the content without its salt. A file that is too long for a source cannot be one. */
  contentHash(ref: Address): Sha256 | undefined {
    if ((this.size(ref.sha256) ?? 0) > LARGEST_WORK_FILE) return undefined;
    const bytes = this.bytes(ref);
    return bytes && sha256(bytes);
  }
}
