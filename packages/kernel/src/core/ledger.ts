// SPDX-License-Identifier: AGPL-3.0-only

import { closeSync, existsSync, fstatSync, fsyncSync, ftruncateSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { type LedgerEvent, LedgerPosition, type NewEvent, type Sha256, assertEvent, check } from "@keraia/schema";
import { KERNEL_ACTOR } from "../version.ts";
import { GENESIS, deepFreeze, readChain } from "./chain.ts";
import { ensureDirectory, writeFileDurably } from "./files.ts";
import { hashJson, sha256 } from "./hash.ts";
import { jcs } from "./jcs.ts";
import { LedgerError } from "./ledger-error.ts";
import { type AcquiredLock, FileLock } from "./lock.ts";
import { type Projection, foldEvents } from "./projection.ts";
import { type Runtime, systemRuntime, timestamp } from "./runtime.ts";
import { newUlid } from "./ulid.ts";

const EVENTS_FILE = "events.jsonl";
const LOCK_FILE = "ledger.lock";
/** Position of the last event, updated after each append. It is what makes a cut tail visible. */
const HEAD_FILE = "head";
const HEAD_SIZE = 128;

/** The system calls whose order and failure decide durability; replaced only by tests. */
export interface LedgerIo {
  write(fd: number, bytes: Uint8Array, position: number): void;
  sync(fd: number): void;
  truncate(fd: number, length: number): void;
}

const systemIo: LedgerIo = {
  write(fd, bytes, position) {
    for (let done = 0; done < bytes.length;) done += writeSync(fd, bytes, done, bytes.length - done, position + done);
  },
  sync: fsyncSync,
  truncate: ftruncateSync,
};

export interface LedgerOptions {
  runtime?: Runtime;
  io?: LedgerIo;
}

/**
 * The append-only, hash-chained event log of a project, and its only writer.
 *
 * Synchronous on purpose: between the check of a command and its recording no other code of
 * the process can run, so commands need no further locking.
 */
export class Ledger {
  readonly #lock: FileLock;
  readonly #fd: number;
  readonly #headFd: number;
  readonly #runtime: Runtime;
  readonly #io: LedgerIo;
  readonly #events: LedgerEvent[];
  /** Keyed by the projection object itself; `state` is the `S` of that projection. */
  readonly #views = new Map<object, { state: object; next: number }>();
  #size: number;
  #state: "open" | "closed" | "failed" = "open";

  private constructor(dir: string, lock: FileLock, events: LedgerEvent[], options: LedgerOptions) {
    this.#lock = lock;
    this.#events = events;
    this.#runtime = options.runtime ?? systemRuntime;
    this.#io = options.io ?? systemIo;
    this.#fd = openSync(join(dir, EVENTS_FILE), "r+");
    this.#headFd = openSync(join(dir, HEAD_FILE), "r+");
    this.#size = fstatSync(this.#fd).size;
  }

  /** Creates a ledger with its first events. The file appears complete or not at all. */
  static create(dir: string, first: readonly [NewEvent, ...NewEvent[]], options: LedgerOptions = {}): Ledger {
    ensureDirectory(dir);
    return withLock(dir, ({ lock }) => {
      if (existsSync(join(dir, EVENTS_FILE))) throw new LedgerError("exists", `there is already a ledger in ${dir}`);
      const { events, bytes } = encode(first, GENESIS, 0, options.runtime ?? systemRuntime);
      writeFileDurably(join(dir, HEAD_FILE), encodeHead(positionOf(events[0]!)));
      writeFileDurably(join(dir, EVENTS_FILE), bytes);
      return new Ledger(dir, lock, events, options);
    });
  }

  /** Takes the lock and loads the ledger, or refuses: a damaged ledger is never opened in part. */
  static open(dir: string, options: LedgerOptions = {}): Ledger {
    return withLock(dir, ({ lock, recovered }) => {
      const ledger = new Ledger(dir, lock, Ledger.read(dir), options);
      if (recovered === undefined) return ledger;
      try {
        ledger.append([{ type: "ledger.lock_recovered", actor: KERNEL_ACTOR, data: recovered ? { pid: recovered.pid, startedAt: recovered.startedAt } : { pid: 0 } }]);
        return ledger;
      } catch (error) {
        ledger.close();
        throw error;
      }
    });
  }

  /** Loads and checks without a lock. While a writer is active the last line may be incomplete (`torn`). */
  static read(dir: string): LedgerEvent[] {
    const events = readChain(readFile(dir, EVENTS_FILE));
    checkHead(dir, events);
    return events;
  }

  /**
   * Replaces an incomplete last line by a `ledger.recovered` event with its hash and length.
   * The record is written over the tail before the rest is cut, so a crash in between leaves
   * another incomplete last line and never an unrecorded cut.
   */
  static recover(dir: string, options: LedgerOptions = {}): Ledger {
    return withLock(dir, ({ lock }) => {
      const bytes = readFile(dir, EVENTS_FILE);
      const end = bytes.lastIndexOf(0x0a) + 1;
      const events = readChain(bytes.subarray(0, end));
      checkHead(dir, events);
      const tail = bytes.subarray(end);
      if (tail.length === 0) throw new LedgerError("nothing_to_recover", "the ledger is complete");
      const record: NewEvent = { type: "ledger.recovered", actor: KERNEL_ACTOR, data: { removedBytes: tail.length, removedSha256: sha256(tail) } };
      const { events: added, bytes: line } = encode([record], events.at(-1)!.hash, events.length, options.runtime ?? systemRuntime);
      const io = options.io ?? systemIo;
      const fd = openSync(join(dir, EVENTS_FILE), "r+");
      try {
        io.write(fd, line, end);
        io.truncate(fd, end + line.length);
        io.sync(fd);
      } finally {
        closeSync(fd);
      }
      return new Ledger(dir, lock, [...events, ...added], options);
    });
  }

  get events(): readonly LedgerEvent[] { return this.#events; }
  get head(): LedgerPosition { return positionOf(this.#events.at(-1)!); }

  /**
   * Records a batch. When this returns, the events are on disk; until then nobody sees them.
   *
   * A batch is one write, not a transaction: a power loss may keep only its first events.
   * Readers must therefore treat a missing follow-up (a check, a completion) as still open.
   */
  append(batch: readonly NewEvent[]): readonly LedgerEvent[] {
    if (this.#state === "closed") throw new LedgerError("closed", "the ledger is closed");
    if (this.#state === "failed") throw new LedgerError("write_failed", "an earlier write failed; reopen the ledger");
    const { events, bytes } = encode(batch, this.head.hash, this.#events.length, this.#runtime);
    if (events.length === 0) return events;
    this.#lock.assertHeld();
    if (fstatSync(this.#fd).size !== this.#size) throw new LedgerError("foreign_write", "the ledger file was changed by somebody else");
    try {
      this.#io.write(this.#fd, bytes, this.#size);
      this.#io.sync(this.#fd);
      // Not synced: a head that lags behind after a crash is legal, one that runs ahead is not possible.
      systemIo.write(this.#headFd, encodeHead(positionOf(events.at(-1)!)), 0);
    } catch (cause) {
      // What reached the disk is unknown, so the only safe continuation is a fresh load.
      this.#state = "failed";
      throw new LedgerError("write_failed", `could not record: ${(cause as Error).message}`, { cause });
    }
    this.#size += bytes.length;
    this.#events.push(...events);
    return events;
  }

  /** State of a projection at the current head. Folds only the events added since the last call. */
  project<S extends object>(projection: Projection<S>): Readonly<S> {
    const view = this.#views.get(projection) ?? { state: projection.init(), next: 0 };
    // Forgotten until the fold succeeds: a handler that throws must not leave half an update behind.
    this.#views.delete(projection);
    foldEvents(this.#events.slice(view.next), projection, view.state as S);
    this.#views.set(projection, { state: view.state, next: this.#events.length });
    return view.state as S;
  }

  close(): void {
    if (this.#state === "closed") return;
    this.#state = "closed";
    closeSync(this.#fd);
    closeSync(this.#headFd);
    this.#lock.release();
  }
}

const positionOf = ({ seq, hash }: LedgerEvent): LedgerPosition => ({ seq, hash });

/** Runs `body` under the lock and gives the lock back if it fails. */
function withLock(dir: string, body: (acquired: AcquiredLock) => Ledger): Ledger {
  if (!existsSync(dir)) throw new LedgerError("missing", `there is no ledger in ${dir}`);
  const acquired = FileLock.acquire(join(dir, LOCK_FILE));
  try {
    return body(acquired);
  } catch (error) {
    acquired.lock.release();
    throw error;
  }
}

function encode(batch: readonly NewEvent[], prev: Sha256, seq: number, runtime: Runtime): { events: LedgerEvent[]; bytes: Uint8Array } {
  const ts = timestamp(runtime);
  const events: LedgerEvent[] = [];
  let text = "";
  for (const item of batch) {
    const body = { ...item, v: 1, seq: seq + events.length, id: newUlid(runtime), ts, prev };
    const line = jcs({ ...body, hash: hashJson(body) });
    // Keep what was hashed, not the caller's object, which the caller may still change.
    const event: unknown = JSON.parse(line);
    assertEvent(event);
    events.push(deepFreeze(event));
    prev = event.hash;
    text += `${line}\n`;
  }
  return { events, bytes: new TextEncoder().encode(text) };
}

/** Fixed size, so that updating it in place never leaves a mixture of lengths. */
const encodeHead = (position: LedgerPosition): Uint8Array => new TextEncoder().encode(`${jcs(position).padEnd(HEAD_SIZE - 1)}\n`);

function checkHead(dir: string, events: readonly LedgerEvent[]): void {
  let head: unknown;
  try {
    head = JSON.parse(readFileSync(join(dir, HEAD_FILE), "utf8"));
  } catch (cause) {
    throw new LedgerError("head_mismatch", `cannot read ${HEAD_FILE}, so the end of the ledger cannot be confirmed`, { cause });
  }
  const checked = check(LedgerPosition, head);
  if (!checked.ok) throw new LedgerError("head_mismatch", `${HEAD_FILE} is damaged: ${checked.path} ${checked.problem}`);
  const { seq, hash } = checked.value;
  if (seq >= events.length) throw new LedgerError("truncated", `the ledger ends at event ${events.length - 1}, but event ${seq} was recorded`);
  if (events[seq]!.hash !== hash) throw new LedgerError("head_mismatch", `event ${seq} is not the one ${HEAD_FILE} names`);
}

function readFile(dir: string, name: string): Uint8Array {
  try {
    return readFileSync(join(dir, name));
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") throw new LedgerError("missing", `there is no ledger in ${dir}`, { cause });
    throw cause;
  }
}
