// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { type BlobLabel, BlobRef, type Sha256, assertValid } from "@keraia/schema";
import { ensureDirectory, writeFileDurably } from "./files.ts";
import { sha256 } from "./hash.ts";
import { jcs } from "./jcs.ts";

export class BlobError extends Error {
  readonly code: "missing" | "corrupt" | "invalid";

  constructor(code: BlobError["code"], message: string) {
    super(message);
    this.name = "BlobError";
    this.code = code;
  }
}

/** Content-addressed store: `<dir>/sha256/<2 hex>/<62 hex>`. The hash is always computed here, never taken from a caller. */
export class BlobStore {
  readonly #dir: string;

  constructor(dir: string) { this.#dir = dir; }

  path(hash: Sha256): string {
    if (!/^sha256:[0-9a-f]{64}$/.test(hash)) throw new BlobError("invalid", `not a sha256 reference: ${JSON.stringify(hash)}`);
    return join(this.#dir, "sha256", hash.slice(7, 9), hash.slice(9));
  }

  has(hash: Sha256): boolean {
    return statSync(this.path(hash), { throwIfNoEntry: false })?.isFile() ?? false;
  }

  put(content: string | Uint8Array, label: BlobLabel): BlobRef {
    const ref = { sha256: sha256(content), ...label } as BlobRef;
    assertValid(BlobRef, ref, "blob reference");
    if (!this.#holds(ref.sha256)) {
      const path = this.path(ref.sha256);
      ensureDirectory(dirname(path));
      writeFileDurably(path, content);
    }
    return ref;
  }

  /** Stores the canonical form, so equal values share one blob. */
  putJson(value: unknown, label: BlobLabel): BlobRef {
    return this.put(jcs(value), label);
  }

  get(hash: Sha256): Uint8Array {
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

  getText(hash: Sha256): string {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(this.get(hash));
  }

  getJson(hash: Sha256): unknown {
    return JSON.parse(this.getText(hash));
  }

  /** An existing file counts only if its content is right; a damaged one gets replaced. */
  #holds(hash: Sha256): boolean {
    try {
      this.get(hash);
      return true;
    } catch (error) {
      if (error instanceof BlobError && error.code !== "invalid") return false;
      throw error;
    }
  }
}
