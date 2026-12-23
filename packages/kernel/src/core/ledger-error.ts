// SPDX-License-Identifier: AGPL-3.0-only

export type LedgerErrorCode =
  /** The last line has no LF, or the last command lacks events: an interrupted write, the only damage `recover` repairs. */
  | "torn"
  /** A line that is not the canonical, valid, correctly chained event it should be. */
  | "corrupt"
  /** The chain is intact, but this program does not know the kind of event, or its format. Nothing may be concluded from the rest. */
  | "too_new"
  /** Complete events are missing at the end. */
  | "truncated"
  /** The head file is missing, damaged or describes another ledger. A person can accept the first two. */
  | "head_mismatch"
  | "nothing_to_recover"
  /** The drive failed while a file of the ledger was read. This says nothing about the ledger, which may be whole. */
  | "unreadable"
  /** An event contradicts its session or slug about its document, or does not say which one it belongs to. */
  | "wrong_document"
  /** The key of the command is already in the ledger. */
  | "command_exists"
  /** More than `maxBytes` in one append. */
  | "too_large"
  | "exists" | "missing"
  /** By another process here; by one on another computer; by nobody knows whom, and then only a person can remove the lock. */
  | "locked" | "locked_elsewhere" | "lock_unclear" | "lock_lost" | "foreign_write" | "write_failed" | "closed";

export class LedgerError extends Error {
  readonly code: LedgerErrorCode;
  /** Zero-based line number, equal to the `seq` the line should have. */
  readonly line: number | undefined;
  /** What a program needs to know about it, by the names the launcher of the server uses (docs/api/README.md 3.1). */
  readonly facts: Readonly<Record<string, string | number>>;

  constructor(code: LedgerErrorCode, message: string, options: { line?: number; facts?: LedgerError["facts"]; cause?: unknown } = {}) {
    super(options.line === undefined ? message : `ledger line ${options.line}: ${message}`, { cause: options.cause });
    this.name = "LedgerError";
    this.code = code;
    this.line = options.line;
    this.facts = options.facts ?? {};
  }
}

/** Reads a file of the ledger. That it is missing, no file, or belongs to somebody else is for the caller; any other failure is one of the drive. */
export function reading<T>(path: string, read: () => T): T {
  try {
    return read();
  } catch (cause) {
    const { code } = cause as NodeJS.ErrnoException;
    if (cause instanceof LedgerError || code === undefined || ["ENOENT", "ENOTDIR", "EISDIR", "EACCES", "EPERM"].includes(code)) throw cause;
    throw new LedgerError("unreadable", `the drive reported ${code} while ${path} was read`, { facts: { path }, cause });
  }
}
