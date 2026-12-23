// SPDX-License-Identifier: AGPL-3.0-only

import { closeSync, existsSync, fstatSync, openSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { type Actor, type Command, type EventData, type LedgerEvent, type LedgerPosition, type NewEvent, assertEvent } from "@keraia/schema";
import { KERNEL_ACTOR } from "../version.ts";
import { GENESIS, deepFreeze, sealEvent } from "./chain.ts";
import { ensureDirectory, syncDirectory, writeFileDurably } from "./files.ts";
import { sha256 } from "./hash.ts";
import { jcs } from "./jcs.ts";
import { LedgerError } from "./ledger-error.ts";
import { EVENTS_FILE, HEAD_FILE, type Head, type LoadProgress, type Loaded, checkHead, finish, isAcceptedLoss, openEvents, readEvents, readHead, readLedger, scanLedger } from "./ledger-file.ts";
import { LedgerIndex } from "./ledger-index.ts";
import { FileLock, LOCK_FILE, lockOf } from "./lock.ts";
import { type Projection, foldEvents } from "./projection.ts";
import { type Runtime, systemRuntime, timestamp } from "./runtime.ts";
import { newUlid } from "./ulid.ts";

const HEAD_SIZE = 128;

/** Replaced only by tests, to interrupt a write. Syncing is part of `Runtime`. */
export interface LedgerIo {
  write(fd: number, bytes: Uint8Array, position: number): void;
  /** Overwrites the head, which is so small that it never ends up half written. */
  head?(fd: number, bytes: Uint8Array): void;
}

const systemIo: LedgerIo = {
  write(fd, bytes, position) {
    for (let done = 0; done < bytes.length;) done += writeSync(fd, bytes, done, bytes.length - done, position + done);
  },
};

/** What the caller says about the command behind a batch; the ledger adds `index` and `count`. */
export type CommandId = Pick<Command, "key" | "fingerprint">;

export interface LedgerOptions {
  runtime?: Runtime;
  io?: LedgerIo;
  /** An append that would write more is refused as `too_large`. */
  maxBytes?: number;
}

export interface RecoverOptions extends LedgerOptions {
  /**
   * The person who accepts that acknowledged events are gone: the ledger is shorter than its recorded
   * head. Never fill this in without asking; the ledger will show the name, the lost range and the old head.
   */
  acceptLostEventsBy?: Extract<Actor, { kind: "human" }>;
  /**
   * The person who accepts that the head file is missing or damaged. Every line is still verified; what is
   * gone is the proof that no events are missing at the end. The ledger will show the name and that fact.
   */
  acceptUnprovenEndBy?: Extract<Actor, { kind: "human" }>;
}

/** A ledger that is ours and that nobody has read yet. */
export interface LockedLedger {
  /**
   * What `Ledger.open` does after it has the lock, in steps of some milliseconds, so that the caller can serve others
   * in between. The last step gives the ledger; before it nothing is written, and the events of the steps are for a
   * further check only: whether they are on the disk is not known yet. To end the check early, call `throw` on it. If it fails, the lock stays: the caller may have to clean up before others come.
   */
  load(): Generator<LoadProgress, Ledger>;
  /** Whether the lock is still ours, before and after `load`. Asks the disk, and needs no free descriptor. */
  isHeld(): boolean;
  /** Gives the lock back, for a caller that got no ledger. Otherwise `close` of the ledger does it. */
  release(): void;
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
  readonly #file: string;
  readonly #runtime: Runtime;
  readonly #io: LedgerIo;
  readonly #maxBytes: number;
  readonly #events: LedgerEvent[];
  readonly #index: LedgerIndex;
  /** Keyed by the projection object itself; `state` is the `S` of that projection. */
  readonly #views = new Map<object, { state: object; next: number }>();
  #size: number;
  #state: "open" | "closed" | "failed" = "open";

  private constructor(dir: string, lock: FileLock, { events, index, size, fd }: Loaded, headFd: number, { runtime = systemRuntime, io = systemIo, maxBytes = Infinity }: LedgerOptions) {
    this.#file = join(dir, EVENTS_FILE);
    this.#lock = lock;
    this.#events = events;
    this.#index = index;
    this.#runtime = runtime;
    this.#io = io;
    this.#maxBytes = maxBytes;
    this.#fd = fd;
    this.#headFd = headFd;
    this.#size = size;
  }

  /**
   * The end of every way to a ledger. Whoever took over a stale lock has to record that before the ledger can be used.
   * If anything fails, the files are closed and the lock is for the caller to give back.
   */
  static #start(dir: string, lock: FileLock, loaded: Loaded, options: LedgerOptions): Ledger {
    let headFd: number | undefined;
    try {
      // The check may have taken long.
      lock.assertHeld();
      headFd = openSync(join(dir, HEAD_FILE), "r+");
      const ledger = new Ledger(dir, lock, loaded, headFd, options);
      ledger.#secure(loaded.proven);
      // A crash may have come between the rename that put the file here and the sync of its name.
      syncDirectory(dir, options.runtime?.sync);
      ledger.append(lock.unrecorded.map((data) => ({ type: "ledger.lock_recovered", actor: KERNEL_ACTOR, data })));
      lock.settle();
      return ledger;
    } catch (error) {
      closeSync(loaded.fd);
      if (headFd !== undefined) closeSync(headFd);
      throw error;
    }
  }

  static *#load(dir: string, lock: FileLock, options: LedgerOptions): Generator<LoadProgress, Ledger> {
    return Ledger.#start(dir, lock, yield* readLedger(dir, "r+"), options);
  }

  /** Creates a ledger with its first events. The file appears complete or not at all. */
  static create(dir: string, first: readonly [NewEvent, ...NewEvent[]], options: LedgerOptions = {}): Ledger {
    const runtime = options.runtime ?? systemRuntime;
    ensureDirectory(dir, runtime.sync);
    return withLock(dir, runtime, (lock) => {
      if (existsSync(join(dir, EVENTS_FILE))) throw new LedgerError("exists", `there is already a ledger in ${dir}`);
      const index = new LedgerIndex();
      const { events, bytes } = encode(first, { events: [], index }, runtime);
      writeFileDurably(join(dir, HEAD_FILE), encodeHead(positionOf(events[0]!)), runtime.sync);
      writeFileDurably(join(dir, EVENTS_FILE), bytes, runtime.sync);
      return Ledger.#start(dir, lock, { events, index, proven: events.length, size: bytes.length, fd: openEvents(dir, "r+") }, options);
    });
  }

  /** Takes the lock and loads the ledger, or refuses: a damaged ledger is never opened in part. */
  static open(dir: string, options: LedgerOptions = {}): Ledger {
    return withLock(dir, options.runtime ?? systemRuntime, (lock) => finish(Ledger.#load(dir, lock, options)));
  }

  /** `open` in two parts, for a server that has to answer while a large ledger is being checked. */
  static lock(dir: string, options: LedgerOptions = {}): LockedLedger {
    const lock = takeLock(dir, options.runtime ?? systemRuntime);
    return { load: () => Ledger.#load(dir, lock, options), isHeld: () => lock.isHeld, release: () => lock.release() };
  }

  /**
   * Loads and checks every line without a lock. What a living writer has not finished is left out; without one it is
   * damage (`torn`). Events that contradict each other keep a ledger from being opened, and not from being read.
   */
  static read(dir: string, { runtime = systemRuntime }: Pick<LedgerOptions, "runtime"> = {}): LedgerEvent[] {
    // The writer may come or go while this reads.
    const isHeld = () => lockOf(dir, runtime.host).state === "held";
    const wasHeld = isHeld();
    const { events, fd } = finish(readLedger(dir, "r", () => wasHeld || isHeld()));
    closeSync(fd);
    return events;
  }

  /**
   * Replaces an interrupted write by a `ledger.recovered` event with its hash and length: an incomplete last
   * line, and all events of a command that is not complete. Nobody was told that they had been recorded.
   * The file is replaced as a whole, so a crash leaves either the old state or the new one.
   *
   * If acknowledged events are missing too, this refuses as `truncated`, and without a readable head file as
   * `head_mismatch`, unless a person accepts exactly that. A head that names another event than the ledger has
   * is no damage but evidence against the ledger, and nobody can accept it here.
   */
  static recover(dir: string, options: RecoverOptions = {}): Ledger {
    const runtime = options.runtime ?? systemRuntime;
    return withLock(dir, runtime, (lock) => {
      const bytes = readEvents(dir);
      const { chain: { items, whole }, index } = finish(scanLedger((from, length) => bytes.subarray(from, from + length), bytes.length));
      if (whole.count === 0) throw new LedgerError("corrupt", "the ledger is empty");
      const events = items.slice(0, whole.count) as LedgerEvent[];
      const tail = bytes.subarray(whole.end);
      const head = readHead(dir);
      const accepted = acceptance(head, events, options);
      if (!accepted) checkHead(head, events);
      if (tail.length === 0 && !accepted) throw new LedgerError("nothing_to_recover", "the ledger is complete");
      const record: NewEvent = {
        type: "ledger.recovered",
        actor: accepted?.by ?? KERNEL_ACTOR,
        data: { removedBytes: tail.length, removedSha256: sha256(tail), ...accepted?.facts },
      };
      const added = encode([record], { events, index }, runtime);
      writeFileDurably(join(dir, EVENTS_FILE), Buffer.concat([bytes.subarray(0, whole.end), added.bytes]), runtime.sync);
      // Only now: whoever is killed before this line leaves a head that `isAcceptedLoss` knows, or none, and a person has to accept that once more.
      writeFileDurably(join(dir, HEAD_FILE), encodeHead(positionOf(added.events[0]!)), runtime.sync);
      const recovered = [...events, ...added.events];
      return Ledger.#start(dir, lock, { events: recovered, index, proven: recovered.length, size: whole.end + added.bytes.length, fd: openEvents(dir, "r+") }, options);
    });
  }

  get events(): readonly LedgerEvent[] { return this.#events; }
  get head(): LedgerPosition { return positionOf(this.#events.at(-1)!); }
  /** Bytes of the recorded events. After a failed write the file may be longer. */
  get size(): number { return this.#size; }

  /** The events a command wrote, for a caller that asks again because it did not get the answer. */
  eventsOf(key: string): readonly LedgerEvent[] | undefined {
    const first = this.#index.commandAt(key);
    return first === undefined ? undefined : this.#events.slice(first, first + this.#events[first]!.command!.count);
  }

  /**
   * Records a batch. When this returns, the events are on disk; until then nobody sees them.
   *
   * With `command` the batch is all or nothing: if a power loss keeps only a part, the ledger does not load
   * before `recover` has removed that part. Without it the first events may be all that is left, so only a
   * batch whose every beginning is harmless may do without. A command can be recorded once; an empty batch
   * records nothing, not even the command.
   */
  append(batch: readonly NewEvent[], command?: CommandId): readonly LedgerEvent[] {
    if (this.#state === "closed") throw new LedgerError("closed", "the ledger is closed");
    if (this.#state === "failed") throw new LedgerError("write_failed", "an earlier write failed; reopen the ledger");
    if (batch.length === 0) return [];
    this.#assertOurs(this.#size);
    const { events, bytes } = this.#encode(batch, command);
    try {
      this.#io.write(this.#fd, bytes, this.#size);
      this.#runtime.sync(this.#fd);
      // Once more, because neither the write nor the sync fails if the file was deleted or replaced meanwhile.
      this.#assertOurs(this.#size + bytes.length);
      this.#writeHead(positionOf(events.at(-1)!));
    } catch (cause) {
      // What reached the disk is unknown, so the only safe continuation is a fresh load.
      this.#state = "failed";
      throw new LedgerError("write_failed", `could not record: ${(cause as Error).message}`, { cause });
    }
    this.#size += bytes.length;
    this.#events.push(...events);
    return events;
  }

  /**
   * Puts on the disk what perhaps only the page cache holds: the events the head does not name yet. Their writer was
   * killed, or its sync failed. After a failed sync the system takes the pages for clean, and the next one succeeds
   * without them, so they are written again.
   */
  #secure(proven: number): void {
    const rest = new TextEncoder().encode(this.#events.slice(proven).map((event) => `${sealEvent(event).line}\n`).join(""));
    if (rest.length > 0) this.#io.write(this.#fd, rest, this.#size - rest.length);
    this.#runtime.sync(this.#fd);
    if (rest.length > 0) this.#writeHead(this.head);
  }

  /** Only after the sync of the events, and not synced itself: a head that lags behind after a crash is legal, one that runs ahead is not possible. */
  #writeHead(position: LedgerPosition): void {
    const write = this.#io.head ?? ((fd, bytes) => systemIo.write(fd, bytes, 0));
    write(this.#headFd, encodeHead(position));
  }

  /** The lock is ours, and the path still leads to the open file, in the size we gave it. */
  #assertOurs(size: number): void {
    this.#lock.assertHeld();
    const [open, there] = [fstatSync(this.#fd), statSync(this.#file, { throwIfNoEntry: false })];
    if (open.size !== size || there?.ino !== open.ino || there.dev !== open.dev) throw new LedgerError("foreign_write", "the ledger file was changed, replaced, moved or deleted by somebody else");
  }

  #encode(batch: readonly NewEvent[], command: CommandId | undefined): Encoded {
    // Before a refusal the index has learned from the events before the refused one, which then do not exist.
    return this.#index.attempt(() => {
      const encoded = encode(batch, { events: this.#events, index: this.#index }, this.#runtime, command);
      if (encoded.bytes.length > this.#maxBytes) throw new LedgerError("too_large", `the append has ${encoded.bytes.length} bytes, more than ${this.#maxBytes}`);
      return encoded;
    });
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

function takeLock(dir: string, runtime: Runtime): FileLock {
  if (!existsSync(dir)) throw new LedgerError("missing", `there is no ledger in ${dir}`);
  return FileLock.acquire(join(dir, LOCK_FILE), runtime);
}

/** Gets a ledger under the lock and gives the lock back if anything fails. */
function withLock(dir: string, runtime: Runtime, body: (lock: FileLock) => Ledger): Ledger {
  const lock = takeLock(dir, runtime);
  try {
    return body(lock);
  } catch (error) {
    lock.release();
    throw error;
  }
}

interface Encoded { events: LedgerEvent[]; bytes: Uint8Array }

/** Turns a batch into events that continue `after`. The index of `after` learns them on the way: they may refer to each other. */
function encode(batch: readonly NewEvent[], after: Pick<Loaded, "events" | "index">, runtime: Runtime, command?: CommandId): Encoded {
  const { index } = after;
  const ts = timestamp(runtime);
  const events: LedgerEvent[] = [];
  let prev = after.events.at(-1)?.hash ?? GENESIS;
  let text = "";
  for (const item of batch) {
    // Only the argument counts: a recorded event that is passed again must not bring its old command along.
    const { command: _, ...said } = item as NewEvent & { command?: unknown };
    const draft = {
      ...said, v: 1, seq: after.events.length + events.length, id: newUlid(runtime), ts, prev, hash: prev,
      doc: index.documentOf(item, () => Buffer.from(runtime.random(16)).toString("hex")),
      ...(item.type === "session.ended" && { data: { ...item.data, counts: index.countsOf(item.session) } }),
      ...(command && { command: { key: command.key, fingerprint: command.fingerprint, index: events.length, count: batch.length } }),
    };
    // Keep a copy: the caller may still change the object it passed.
    const event: unknown = JSON.parse(jcs(draft));
    assertEvent(event);
    const { hash, line } = sealEvent(event);
    event.hash = hash;
    index.add(event);
    events.push(deepFreeze(event));
    prev = hash;
    text += `${line}\n`;
  }
  return { events, bytes: new TextEncoder().encode(text) };
}

/** Fixed size, so that updating it in place never leaves a mixture of lengths. */
const encodeHead = (position: LedgerPosition): Uint8Array => new TextEncoder().encode(`${jcs(position).padEnd(HEAD_SIZE - 1)}\n`);

/** What a person has accepted, if it is what happened. Each kind of loss needs a consent of its own. */
function acceptance(head: Head, events: readonly LedgerEvent[], options: RecoverOptions): { by: Actor; facts: Partial<EventData<"ledger.recovered">> } | undefined {
  if (typeof head === "string") return options.acceptUnprovenEndBy && { by: options.acceptUnprovenEndBy, facts: { unprovenEnd: { head } } };
  if (head.seq < events.length || isAcceptedLoss(head, events)) return undefined;
  return options.acceptLostEventsBy && { by: options.acceptLostEventsBy, facts: { lost: { from: events.length, head } } };
}
