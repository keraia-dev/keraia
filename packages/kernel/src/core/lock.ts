// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { LedgerError } from "./ledger-error.ts";

/** Clock corrections move the computed boot time a little; a reboot moves it by at least one session. */
const BOOT_TOLERANCE_MS = 600_000;
/** Between creating the file and writing its content an owner needs microseconds, not seconds. */
const EMPTY_LOCK_GRACE_MS = 10_000;

export interface LockOwner {
  pid: number;
  startedAt: string;
  bootedAt: number;
  /** Start of the process in clock ticks since boot; Linux only. */
  processStart?: string;
  token: string;
}

export interface AcquiredLock {
  lock: FileLock;
  /** Owner of the stale lock that was taken over; `null` if its file was unreadable. */
  recovered?: LockOwner | null;
}

/**
 * Advisory lock of the single writer, for processes of one machine.
 *
 * It does not have to be perfect: a writer also checks before every append that the lock is
 * still its own and that nobody else wrote, and a forked chain does not load.
 */
export class FileLock {
  readonly #path: string;
  readonly #text: string;

  private constructor(path: string, text: string) {
    this.#path = path;
    this.#text = text;
  }

  static acquire(path: string): AcquiredLock {
    const start = processStart(process.pid);
    const token = randomUUID();
    const self: LockOwner = { pid: process.pid, startedAt: STARTED_AT, bootedAt: bootedAt(), ...(start !== undefined && { processStart: start }), token };
    const text = JSON.stringify(self);
    for (let attempt = 0; attempt < 5; attempt++) {
      if (createExclusively(path, text)) return { lock: new FileLock(path, text) };
      const found = readLock(path);
      if (found === undefined) continue; // released a moment ago
      const owner = parseOwner(found);
      if (isHeld(path, owner)) throw new LedgerError("locked", owner ? `the ledger is in use by process ${owner.pid} (started ${owner.startedAt})` : "the ledger is being opened by another process");

      // Judging took time, and others may have judged the same. Only the holder of this second file
      // may replace a stale lock, after looking again; the lock file never disappears in between.
      const takeover = `${path}.takeover`;
      if (!createExclusively(takeover, text)) throw new LedgerError("locked", `another process is taking over a stale lock; if none is running, delete ${takeover}`);
      try {
        if (readLock(path) !== found || isHeld(path, owner)) continue;
        writeFileSync(`${path}.${token}`, text, { mode: 0o600 });
        renameSync(`${path}.${token}`, path);
        return { lock: new FileLock(path, text), recovered: owner };
      } finally {
        rmSync(takeover, { force: true });
      }
    }
    throw new LedgerError("locked", "other processes keep taking the ledger lock");
  }

  assertHeld(): void {
    if (readLock(this.#path) !== this.#text) throw new LedgerError("lock_lost", "the ledger lock was taken by another process");
  }

  release(): void {
    if (readLock(this.#path) === this.#text) rmSync(this.#path, { force: true });
  }
}

function createExclusively(path: string, text: string): boolean {
  try {
    writeFileSync(path, text, { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if (codeOf(error) === "EEXIST") return false;
    throw error;
  }
}

/** A lock without readable content belongs to a process that is just writing it, unless it is old. */
const isHeld = (path: string, owner: LockOwner | null): boolean => (owner ? isAlive(owner) : ageOf(path) < EMPTY_LOCK_GRACE_MS);

/** Errs towards "alive": a wrong yes asks the user to look, a wrong no would let two writers in. */
function isAlive(owner: LockOwner): boolean {
  if (owner.pid === process.pid) return owner.startedAt === STARTED_AT;
  if (Math.abs(owner.bootedAt - bootedAt()) > BOOT_TOLERANCE_MS) return false;
  const start = processStart(owner.pid);
  if (start !== undefined && owner.processStart !== undefined) return start === owner.processStart;
  try {
    process.kill(owner.pid, 0);
    return true;
  } catch (error) {
    return codeOf(error) !== "ESRCH";
  }
}

const STARTED_AT = new Date(performance.timeOrigin).toISOString();
const bootedAt = (): number => Math.round(Date.now() - uptime() * 1000);

/** Detects a recycled PID. macOS offers this only through other programs, which the kernel must not run. */
function processStart(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "latin1");
    // The second field is the program name in parentheses and may contain spaces; start time is field 22.
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch {
    return undefined;
  }
}

function readLock(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
}

function parseOwner(text: string): LockOwner | null {
  try {
    const owner = JSON.parse(text) as LockOwner;
    return Number.isSafeInteger(owner.pid) && owner.pid > 0 && Number.isFinite(owner.bootedAt) && typeof owner.startedAt === "string" ? owner : null;
  } catch {
    return null;
  }
}

const ageOf = (path: string): number => Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0);
const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;
