// SPDX-License-Identifier: AGPL-3.0-only

export type LedgerErrorCode =
  /** The last line has no LF: an interrupted write, the only damage `recover` repairs. */
  | "torn"
  /** A line that is not the canonical, valid, correctly chained event it should be. */
  | "corrupt"
  /** Complete events are missing at the end. */
  | "truncated"
  /** The head file is missing, unreadable or describes another ledger. */
  | "head_mismatch"
  | "nothing_to_recover"
  | "exists" | "missing"
  | "locked" | "lock_lost" | "foreign_write" | "write_failed" | "closed";

export class LedgerError extends Error {
  readonly code: LedgerErrorCode;
  /** Zero-based line number, equal to the `seq` the line should have. */
  readonly line: number | undefined;

  constructor(code: LedgerErrorCode, message: string, options: { line?: number; cause?: unknown } = {}) {
    super(options.line === undefined ? message : `ledger line ${options.line}: ${message}`, { cause: options.cause });
    this.name = "LedgerError";
    this.code = code;
    this.line = options.line;
  }
}
