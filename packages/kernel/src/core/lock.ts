// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { EVENTS, type EventData, check } from "@keraia/schema";
import { writeFileDurably } from "./files.ts";
import { LedgerError } from "./ledger-error.ts";
import type { Runtime } from "./runtime.ts";

/** Clock corrections move the computed boot time a little; a reboot moves it by at least one session. */
const BOOT_TOLERANCE_MS = 600_000;
/** Between creating the file and writing its content an owner needs microseconds, not seconds. */
const EMPTY_LOCK_GRACE_MS = 10_000;

/** What the ledger records about a stale lock; `pid: 0` if its file was unreadable. */
export type Takeover = EventData<"ledger.lock_recovered">;

interface LockOwner {
  pid: number;
  startedAt: string;
  bootedAt: number;
  /** Start of the process in clock ticks since boot; Linux only. */
  processStart?: string;
  /** Tells apart two locks of one process. */
  token: string;
  /** Takeovers up to this one that are not in the ledger yet. If this owner dies too, the next one records them. */
  unrecorded?: Takeover[];
}

/**
 * Advisory lock of the single writer, for processes of one machine.
 *
 * It does not have to be perfect: a writer also checks before every append that the lock is
 * still its own and that nobody else wrote, and a forked chain does not load.
 *
 * A stale lock is the only trace of an owner that died, so it is never simply removed: until `settle`,
 * the new lock carries the trace, and `release` puts the old lock back.
 */
export class FileLock {
  readonly #path: string;
  readonly #self: LockOwner;
  readonly #sync: Runtime["sync"];
  /** The stale lock that this one replaced, as long as the ledger does not know about it. */
  #stale: { text: string; mtimeMs: number } | undefined;

  private constructor(path: string, self: LockOwner, sync: Runtime["sync"], stale?: { text: string; mtimeMs: number }) {
    this.#path = path;
    this.#self = self;
    this.#sync = sync;
    this.#stale = stale;
  }

  /** Dead owners the ledger has to record before `settle`, the latest one last. */
  get unrecorded(): readonly Takeover[] { return this.#self.unrecorded ?? []; }

  static acquire(path: string, sync: Runtime["sync"]): FileLock {
    const start = processStart(process.pid);
    const token = randomUUID();
    const self: LockOwner = { pid: process.pid, startedAt: STARTED_AT, bootedAt: bootedAt(), ...(start !== undefined && { processStart: start }), token };
    for (let attempt = 0; attempt < 5; attempt++) {
      if (createExclusively(path, JSON.stringify(self))) return new FileLock(path, self, sync);
      const found = readLock(path);
      if (found === undefined) continue; // released a moment ago
      const owner = parseOwner(found);
      if (isHeld(path, owner)) throw new LedgerError("locked", owner ? `the ledger is in use by process ${owner.pid} (started ${owner.startedAt})` : "the ledger is being opened by another process");

      // Judging took time, and others may have judged the same. Only the holder of this second file
      // may replace a stale lock, after looking again; the lock file never disappears in between.
      const takeover = `${path}.takeover`;
      if (!createExclusively(takeover, JSON.stringify(self))) throw new LedgerError("locked", `another process is taking over a stale lock; if none is running, delete ${takeover}`);
      try {
        if (readLock(path) !== found || isHeld(path, owner)) continue;
        const dead: Takeover = owner ? { pid: owner.pid, startedAt: owner.startedAt } : { pid: 0 };
        const heir = { ...self, unrecorded: [...(owner?.unrecorded ?? []), dead].map(readable) };
        const lock = new FileLock(path, heir, sync, { text: found, mtimeMs: statSync(path).mtimeMs });
        try {
          writeFileDurably(path, JSON.stringify(heir), sync);
        } catch (error) {
          lock.release();
          throw error;
        }
        return lock;
      } finally {
        rmSync(takeover, { force: true });
      }
    }
    throw new LedgerError("locked", "other processes keep taking the ledger lock");
  }

  assertHeld(): void {
    if (!this.#isOwn()) throw new LedgerError("lock_lost", "the ledger lock was taken by another process");
  }

  /** To be called once the ledger has recorded the takeovers. A crash just before it makes the next owner record them again. */
  settle(): void {
    if (this.#stale === undefined) return;
    const { unrecorded: _, ...self } = this.#self;
    writeFileDurably(this.#path, JSON.stringify(self), this.#sync);
    this.#stale = undefined;
  }

  release(): void {
    if (!this.#isOwn()) return;
    if (this.#stale === undefined) return rmSync(this.#path, { force: true });
    const { text, mtimeMs } = this.#stale;
    try {
      // The lock has to be given back even if the disk refuses to sync.
      writeFileDurably(this.#path, text, (fd) => { try { this.#sync(fd); } catch { /* see above */ } });
      utimesSync(this.#path, mtimeMs / 1000, mtimeMs / 1000);
    } catch {
      // Then this lock stays, with the trace in it. It becomes stale itself when the process ends.
    }
  }

  #isOwn(): boolean {
    const text = readLock(this.#path);
    return text !== undefined && parseOwner(text)?.token === this.#self.token;
  }
}

/** Nonsense in a lock file must not end up in an event, or the ledger could never be opened again. */
const readable = (takeover: Takeover): Takeover => (check(EVENTS["ledger.lock_recovered"], takeover).ok ? takeover : { pid: 0 });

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
    return Number.isSafeInteger(owner.pid) && owner.pid > 0 && Number.isFinite(owner.bootedAt) && typeof owner.startedAt === "string" && Array.isArray(owner.unrecorded ?? []) ? owner : null;
  } catch {
    return null;
  }
}

const ageOf = (path: string): number => Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0);
const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;
