// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type BlobLabel, FetchRecord, type Sha256, check } from "@keraia/schema";
import { BlobError, type BlobStore, ensureDirectory, hashJson, jcs, writeFileDurably } from "../core/index.ts";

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

  get(url: string, accept: string | undefined, notBefore: number, label: BlobLabel): { record: AnsweredRecord; bytes: Uint8Array } | undefined {
    try {
      const { record } = JSON.parse(readFileSync(this.#path(url, accept), "utf8")) as { record: unknown };
      const checked = check(FetchRecord, record);
      if (!checked.ok || checked.value.outcome === "undetermined") return undefined;
      const found = checked.value;
      if (found.url !== url || found.accept !== accept || Date.parse(found.at) < notBefore) return undefined;
      const bytes = this.#blobs.get(found.sha256);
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
