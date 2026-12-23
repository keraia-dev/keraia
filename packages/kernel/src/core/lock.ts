// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { EVENTS, type EventData, check } from "@keraia/schema";
import { discard, writeFileDurably } from "./files.ts";
import { sha256 } from "./hash.ts";
import { type Host, systemHost } from "./host.ts";
import { LedgerError } from "./ledger-error.ts";
import type { Runtime } from "./runtime.ts";

export const LOCK_FILE = "ledger.lock";
/** Between creating the file and writing its content an owner needs microseconds, not seconds. */
const NAMELESS_LOCK_GRACE_MS = 10_000;
/** The first byte of every lock, written alone. Some volumes number a file only when it has content [measured on exFAT and FAT32]. */
const FIRST_BYTE = "{";

/** What the ledger records about a stale lock; `pid: 0` if its file was empty. */
export type Takeover = EventData<"ledger.lock_recovered">;
type LockRuntime = Pick<Runtime, "sync" | "host" | "step">;

export interface LockOwner {
  readonly pid: number;
  /** For a person, like `host` and `program`. */
  readonly startedAt: string;
  readonly host: string;
  readonly program: string;
  /** `id`, `boot` and `startOf` of its `Host`. */
  readonly hostId: string;
  readonly boot: string;
  readonly start: string;
  /** Device and inode of the lock itself: a copy names another file than it is. */
  readonly file: string;
  /** Tells apart two locks of one process. */
  readonly token: string;
  /** Takeovers up to this one that are not in the ledger yet. If this owner dies too, the next one records them. */
  readonly unrecorded?: readonly Takeover[];
}

/**
 * - `held`: its owner lives, or is just writing it;
 * - `stale`: its owner is proven to be dead, or it is the copy of a lock that lies elsewhere;
 * - `elsewhere`: its owner is on another computer, so nothing here says whether it lives;
 * - `unclear`: nothing says whose it is.
 */
export type LockState = { readonly state: "free" | "unclear"; readonly owner?: undefined } | { readonly state: "held" | "stale" | "elsewhere"; readonly owner: LockOwner | undefined };

/** What the lock of the ledger in `dir` says now. Changes nothing. */
export function lockOf(dir: string, host: Host = systemHost()): LockState {
  const found = readLock(join(dir, LOCK_FILE));
  return found ? judge(found, host) : { state: "free" };
}

/**
 * Lock of the single writer.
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
  /** The lock itself, open until it is given back: whoever wants to look at it must not need a descriptor, because clients can use them all up. */
  #fd: number | undefined;
  /** The stale lock that this one replaced, as long as the ledger does not know about it. */
  #stale: LockFile | undefined;

  private constructor(path: string, self: LockOwner, sync: Runtime["sync"], fd: number, stale?: LockFile) {
    this.#path = path;
    this.#self = self;
    this.#sync = sync;
    this.#fd = fd;
    this.#stale = stale;
  }

  /** Dead owners the ledger has to record before `settle`, the latest one last. */
  get unrecorded(): readonly Takeover[] { return this.#self.unrecorded ?? []; }

  static acquire(path: string, runtime: LockRuntime): FileLock {
    const { sync, host = systemHost(), step = () => {} } = runtime;
    const self: LockOwner = {
      pid: process.pid, startedAt: STARTED_AT, host: host.name, program: host.program, hostId: host.id, boot: host.boot, start: host.startOf(process.pid) ?? "",
      file: "", token: randomUUID(),
    };
    for (let attempt = 0; attempt < 5; attempt++) {
      const fd = create(path, self, sync);
      if (fd !== undefined) {
        const lock = new FileLock(path, self, sync, fd);
        // Whoever takes this file for an abandoned one before it has content replaces it, and then it is not ours.
        if (lock.isHeld) {
          step("lock.acquired");
          return lock;
        }
        closeSync(fd);
      }
      const found = readLock(path);
      if (found === undefined) continue; // released a moment ago
      const owner = deadOwner(found, host);
      step("lock.judged_stale");
      const heir = { ...self, unrecorded: [...(owner?.unrecorded ?? []), owner ? { pid: owner.pid, startedAt: owner.startedAt } : { pid: 0 }].map(readable) };
      const taken = replace(found, heir, { sync, host, step });
      if (taken === undefined) continue;
      step("lock.acquired");
      return new FileLock(path, heir, sync, taken, found);
    }
    throw new LedgerError("locked", "other processes keep taking the ledger lock");
  }

  /** Whether the path still leads to our file with our name in it. */
  get isHeld(): boolean {
    if (this.#fd === undefined) return false;
    const there = statSync(this.#path, { bigint: true, throwIfNoEntry: false });
    return there !== undefined && identityOf(there) === identityOf(fstatSync(this.#fd, { bigint: true })) && parseOwner(textOf(this.#fd))?.token === this.#self.token;
  }

  assertHeld(): void {
    if (!this.isHeld) throw new LedgerError("lock_lost", "the ledger lock was taken by another process");
  }

  /** To be called once the ledger has recorded the takeovers. A crash just before it makes the next owner record them again. */
  settle(): void {
    if (this.#stale === undefined) return;
    const { unrecorded: _, ...self } = this.#self;
    const next = `${this.#path}.takeover-${self.token}`;
    const fd = create(next, self, this.#sync);
    renameSync(next, this.#path);
    this.#close();
    this.#fd = fd;
    this.#stale = undefined;
  }

  release(): void {
    const { isHeld } = this;
    this.#close();
    if (!isHeld) return;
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

  #close(): void {
    if (this.#fd !== undefined) closeSync(this.#fd);
    this.#fd = undefined;
  }
}

/**
 * Puts `heir` in the place of a stale lock and returns its open file. `undefined`: somebody else was faster.
 *
 * Judging took time, and others may have judged the same. So each of them first makes a file whose name stands for
 * exactly this stale lock, which only one can do; the others see that its owner lives. If that owner dies too, the file
 * is a stale lock like any other, and the next file stands for it. The last file then becomes the lock by a rename, if
 * all before it are still what they were. The lock never disappears in between, and no state a crash leaves needs a person.
 */
function replace(stale: LockFile, heir: LockOwner, { sync, host, step }: Required<LockRuntime>): number | undefined {
  const passed = [stale];
  for (;;) {
    const last = passed.at(-1)!;
    const claim = `${stale.path}.takeover-${sha256(`${basename(last.path)}\n${last.text}`).slice(7, 23)}`;
    const fd = create(claim, heir, sync);
    if (fd !== undefined) {
      let isOurs = false;
      try {
        step("lock.claimed");
        if (!passed.every(({ path, text }) => readLock(path)?.text === text)) return undefined;
        renameSync(claim, stale.path);
        isOurs = true;
      } finally {
        if (!isOurs) {
          closeSync(fd);
          discard(claim);
        }
      }
      sweep(stale.path);
      return fd;
    }
    const other = readLock(claim);
    if (other === undefined) return undefined;
    deadOwner(other, host);
    passed.push(other);
  }
}

/** Removes what killed takeovers have left. Files that stay do no harm. */
function sweep(path: string): void {
  try {
    for (const name of readdirSync(dirname(path))) if (name.startsWith(`${basename(path)}.takeover`)) rmSync(join(dirname(path), name), { force: true });
  } catch {
    // See above.
  }
}

/** Nonsense in a lock file must not end up in an event, or the ledger could never be opened again. */
const readable = (takeover: Takeover): Takeover => (check(EVENTS["ledger.lock_recovered"], takeover).ok ? takeover : { pid: 0 });

/** Makes a lock that names its own file, and leaves that open. `undefined`: there is one. */
function create(path: string, owner: LockOwner, sync: Runtime["sync"]): number | undefined {
  let fd: number;
  try {
    fd = openSync(path, "wx+", 0o600);
  } catch (error) {
    if (codeOf(error) === "EEXIST") return undefined;
    throw error;
  }
  try {
    writeSync(fd, FIRST_BYTE);
    writeFileSync(fd, JSON.stringify({ ...owner, file: identityOf(fstatSync(fd, { bigint: true })) }).slice(FIRST_BYTE.length));
    // Otherwise a power cut could leave a lock that says nothing, and nobody could tell that its owner is dead.
    sync(fd);
    return fd;
  } catch (error) {
    closeSync(fd);
    discard(path);
    throw error;
  }
}

/** The owner of a stale lock; `undefined` if it never got as far as writing its name. Refuses every other lock. */
function deadOwner(found: LockFile, host: Host): LockOwner | undefined {
  const judged = judge(found, host);
  if (judged.state === "stale") return judged.owner;
  if (judged.state === "free" || judged.state === "unclear") throw new LedgerError("lock_unclear", `nothing says whose lock this is; if no program uses the ledger, remove it: rm ${found.path}`);
  const { owner } = judged;
  if (!owner) throw new LedgerError("locked", "the ledger is being opened by another process");
  const { pid, startedAt, program: command } = owner;
  if (judged.state === "held") throw new LedgerError("locked", `the ledger is in use by process ${pid}, ${command}, started ${startedAt}`, { facts: { pid, command } });
  throw new LedgerError("locked_elsewhere", `the ledger is in use on ${owner.host}, by process ${pid}, ${command}, started ${startedAt}`, { facts: { pid, host: owner.host, startedAt, command } });
}

/** Errs towards "alive": a wrong yes asks the user to look, a wrong no would let two writers in. Silence and clocks prove nothing. */
function judge({ text, file, mtimeMs }: LockFile, host: Host): LockState {
  const owner = parseOwner(text);
  const stale = { state: "stale", owner } as const;
  const held = { state: "held", owner } as const;
  // Nobody has owned a lock without a name yet: whoever made it looks at it once more after writing. One from the future
  // was made before somebody set the clock back.
  if (text === "" || text === FIRST_BYTE) return Math.abs(Date.now() - mtimeMs) > NAMELESS_LOCK_GRACE_MS ? stale : held;
  if (!owner) return { state: "unclear" };
  if (!isHere(owner, file, host)) return { state: "elsewhere", owner };
  if (owner.file !== file) return stale;
  if (owner.boot !== host.boot && owner.boot !== "" && host.boot !== "") return stale;
  if (owner.pid === process.pid && owner.startedAt !== STARTED_AT) return stale;
  const start = host.startOf(owner.pid);
  if (start === undefined) return stale;
  return start === owner.start || start === "" || owner.start === "" ? held : stale;
}

/** A program that cannot ask the system knows its computer only by name, and two can have the same. Then the file has to be the same one too: no copy is. */
const isHere = ({ host: name, hostId, file }: LockOwner, found: string, host: Host): boolean =>
  hostId === host.id || (name === host.name && (hostId === name || host.id === name) && file === found);

const STARTED_AT = new Date(performance.timeOrigin).toISOString();

interface LockFile { readonly path: string; readonly text: string; readonly file: string; readonly mtimeMs: number }

function readLock(path: string): LockFile | undefined {
  let fd: number;
  try {
    // Without waiting: whoever opens a pipe that lies there would do so for ever.
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
  try {
    // Both from one open file: the path may lead to another one a moment later.
    const stat = fstatSync(fd, { bigint: true });
    return { path, text: stat.isFile() ? readFileSync(fd, "utf8") : "not a file", file: identityOf(stat), mtimeMs: Number(stat.mtimeMs) };
  } finally {
    closeSync(fd);
  }
}

/** All of an open file, wherever reading or writing it has ended before. */
function textOf(fd: number): string {
  const bytes = Buffer.alloc(fstatSync(fd).size);
  return bytes.toString("utf8", 0, readSync(fd, bytes, 0, bytes.length, 0));
}
const identityOf = ({ dev, ino }: { dev: bigint; ino: bigint }): string => `${dev}:${ino}`;

function parseOwner(text: string): LockOwner | undefined {
  try {
    const owner = JSON.parse(text) as LockOwner;
    const { pid, startedAt, host, program, hostId, boot, start, file, token, unrecorded = [] } = owner;
    const isWhole = Number.isSafeInteger(pid) && pid > 0 && [startedAt, host, program, hostId, boot, start, file, token].every((value) => typeof value === "string") && Array.isArray(unrecorded);
    return isWhole ? owner : undefined;
  } catch {
    return undefined;
  }
}

const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;
