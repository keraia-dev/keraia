// SPDX-License-Identifier: AGPL-3.0-only

export type BundleErrorCode =
  /** The ledger does not know the document or the release, or it is the other kind of ledger. */
  | "unknown_document" | "unknown_release" | "wrong_ledger"
  /** The release has no signature. */
  | "release_not_ready"
  /** The branch has no build, or claims, labels or facts have changed since the last one: build first. */
  | "not_built"
  /** An event about a source of the document would become a stub. */
  | "source_would_be_hidden"
  | "blob_missing" | "blob_corrupt" | "ledger_corrupt"
  /** Above a limit of the format. */
  | "too_large"
  /** `publishBundle`: another file has the name. */
  | "exists";

export class BundleError extends Error {
  readonly code: BundleErrorCode;
  /** Blobs, sources or files it is about. */
  readonly items: readonly string[];

  constructor(code: BundleErrorCode, message: string, items: readonly string[] = []) {
    super(message);
    this.name = "BundleError";
    this.code = code;
    this.items = items;
  }
}
