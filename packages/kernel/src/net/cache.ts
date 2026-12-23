// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type BlobLabel, FetchRecord, type SaltedClass, type Sha256, check } from "@keraia/schema";
import { BlobError, type BlobStore, ensureDirectory, hashJson, jcs, writeFileDurably } from "../core/index.ts";

/**
 * A fetched body is stored without a salt: its record names the plain hash anyway, so that a third party can
 * compare it. That rules out the private classes; anything private must not be fetched into them.
 */
export type OpenLabel = Exclude<BlobLabel, { class: SaltedClass }>;
export type AnsweredRecord = Exclude<FetchRecord, { outcome: "undetermined" }>;

/**
 * Answers on disk, keyed by the recorded form of the URL and by `Accept`. The bodies live in the
 * blob store, so a cached body is verified against its hash on every read. Derived data: the
 * directory may be deleted at any time, and an entry that does not check out is a miss.
 */
export class HttpCache {
  readonly #dir: string;
  readonly #blobs: BlobStore;

  constructor(dir: string, blobs: BlobStore) {
    this.#dir = dir;
    this.#blobs = blobs;
  }

  /** An answer that was given within this time. One from the future was stored under a wrong clock, and nobody knows how old it is. */
  get(url: string, accept: string | undefined, given: { readonly from: number; readonly to: number }, label: OpenLabel): { record: AnsweredRecord; bytes: Uint8Array } | undefined {
    try {
      const { record } = JSON.parse(readFileSync(this.#path(url, accept), "utf8")) as { record: unknown };
      const checked = check(FetchRecord, record);
      if (!checked.ok || checked.value.outcome === "undetermined") return undefined;
      const found = checked.value;
      const at = Date.parse(found.at);
      if (found.url !== url || found.accept !== accept || at < given.from || at > given.to) return undefined;
      const bytes = this.#blobs.get({ sha256: found.sha256, class: label.class });
      return { record: { ...found, cached: true, body: { sha256: found.sha256, ...label } }, bytes };
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code === "ENOENT" || error instanceof SyntaxError || error instanceof TypeError || error instanceof BlobError) return undefined;
      throw error;
    }
  }

  put(record: AnsweredRecord): void {
    ensureDirectory(this.#dir);
    writeFileDurably(this.#path(record.url, record.accept), jcs({ record }));
  }

  #path(url: string, accept: string | undefined): string {
    const key: Sha256 = hashJson(["GET", url, accept ?? null]);
    return join(this.#dir, `${key.slice(7)}.json`);
  }
}
