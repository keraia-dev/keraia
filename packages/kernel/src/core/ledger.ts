// SPDX-License-Identifier: AGPL-3.0-only

import { closeSync, existsSync, fstatSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { type Actor, type Command, type EventData, type LedgerEvent, LedgerPosition, type NewEvent, assertEvent, check } from "@keraia/schema";
import { KERNEL_ACTOR } from "../version.ts";
import { GENESIS, deepFreeze, readChain, scanChain, sealEvent } from "./chain.ts";
import { ensureDirectory, syncFile, writeFileDurably } from "./files.ts";
import { sha256 } from "./hash.ts";
import { jcs } from "./jcs.ts";
import { LedgerError } from "./ledger-error.ts";
import { LedgerIndex } from "./ledger-index.ts";
import { FileLock } from "./lock.ts";
import { type Projection, foldEvents } from "./projection.ts";
import { type Runtime, systemRuntime, timestamp } from "./runtime.ts";
import { newUlid } from "./ulid.ts";

const EVENTS_FILE = "events.jsonl";
const LOCK_FILE = "ledger.lock";
/** Position of the last event, updated after each append. It is what makes a cut tail visible. */
const HEAD_FILE = "head";
const HEAD_SIZE = 128;

/** Replaced only by tests, to interrupt a write. Syncing is part of `Runtime`. */
export interface LedgerIo {
  write(fd: number, bytes: Uint8Array, position: number): void;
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
  #index: LedgerIndex;
  /** Keyed by the projection object itself; `state` is the `S` of that projection. */
  readonly #views = new Map<object, { state: object; next: number }>();
  #size: number;
  #state: "open" | "closed" | "failed" = "open";

  private constructor(dir: string, lock: FileLock, { events, index }: Loaded, options: LedgerOptions) {
    this.#lock = lock;
    this.#events = events;
    this.#index = index;
    this.#runtime = options.runtime ?? systemRuntime;
    this.#io = options.io ?? systemIo;
    this.#fd = openSync(join(dir, EVENTS_FILE), "r+");
    this.#headFd = openSync(join(dir, HEAD_FILE), "r+");
    this.#size = fstatSync(this.#fd).size;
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
      return new Ledger(dir, lock, { events, index }, options);
    });
  }

  /** Takes the lock and loads the ledger, or refuses: a damaged ledger is never opened in part. */
  static open(dir: string, options: LedgerOptions = {}): Ledger {
    const runtime = options.runtime ?? systemRuntime;
    return withLock(dir, runtime, (lock) => {
      const loaded = load(dir);
      // A writer that was killed may have left events that only the page cache holds; nobody may see them before the disk has them.
      syncFile(join(dir, EVENTS_FILE), runtime.sync);
      return new Ledger(dir, lock, loaded, options);
    });
  }

  /** Loads and checks without a lock. While a writer is active the last line or command may be incomplete (`torn`). */
  static read(dir: string): LedgerEvent[] {
    return load(dir).events;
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
      const bytes = readFile(dir, EVENTS_FILE);
      const { items, whole } = scanChain(bytes, false);
      if (whole.count === 0) throw new LedgerError("corrupt", "the ledger is empty");
      const events = items.slice(0, whole.count) as LedgerEvent[];
      const index = LedgerIndex.of(events);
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
      // Only now: a crash before this line leaves the old head or none, and a person has to accept it once more.
      writeFileDurably(join(dir, HEAD_FILE), encodeHead(positionOf(added.events[0]!)), runtime.sync);
      return new Ledger(dir, lock, { events: [...events, ...added.events], index }, options);
    });
  }

  get events(): readonly LedgerEvent[] { return this.#events; }
  get head(): LedgerPosition { return positionOf(this.#events.at(-1)!); }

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
    this.#lock.assertHeld();
    if (fstatSync(this.#fd).size !== this.#size) throw new LedgerError("foreign_write", "the ledger file was changed by somebody else");
    const { events, bytes } = this.#encode(batch, command);
    try {
      this.#io.write(this.#fd, bytes, this.#size);
      this.#runtime.sync(this.#fd);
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

  #encode(batch: readonly NewEvent[], command: CommandId | undefined): Encoded {
    try {
      return encode(batch, { events: this.#events, index: this.#index }, this.#runtime, command);
    } catch (error) {
      // The index has learned from the events before the refused one, which now do not exist.
      this.#index = LedgerIndex.of(this.#events);
      throw error;
    }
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

/**
 * Gets a ledger under the lock and gives the lock back if anything fails. Whoever took over a stale lock
 * has to record that before the ledger can be used, whichever way the ledger was obtained.
 */
function withLock(dir: string, runtime: Runtime, body: (lock: FileLock) => Ledger): Ledger {
  if (!existsSync(dir)) throw new LedgerError("missing", `there is no ledger in ${dir}`);
  const lock = FileLock.acquire(join(dir, LOCK_FILE), runtime.sync);
  let ledger: Ledger | undefined;
  try {
    ledger = body(lock);
    ledger.append(lock.unrecorded.map((data) => ({ type: "ledger.lock_recovered", actor: KERNEL_ACTOR, data })));
    lock.settle();
    return ledger;
  } catch (error) {
    if (ledger) ledger.close();
    else lock.release();
    throw error;
  }
}

interface Loaded { events: LedgerEvent[]; index: LedgerIndex }
interface Encoded { events: LedgerEvent[]; bytes: Uint8Array }

function load(dir: string): Loaded {
  const events = readChain(readFile(dir, EVENTS_FILE));
  const index = LedgerIndex.of(events);
  checkHead(readHead(dir), events);
  return { events, index };
}

/** Turns a batch into events that continue `after`. The index of `after` learns them on the way: they may refer to each other. */
function encode(batch: readonly NewEvent[], after: Loaded, runtime: Runtime, command?: CommandId): Encoded {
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

/** The recorded end of the ledger, or why there is none. */
type Head = LedgerPosition | "missing" | "damaged";

function readHead(dir: string): Head {
  let text: string;
  try {
    text = readFileSync(join(dir, HEAD_FILE), "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    // A file that is there but cannot be read is not lost: this has to be fixed first, not accepted.
    throw new LedgerError("head_mismatch", `cannot read ${HEAD_FILE}: ${(cause as Error).message}`, { cause });
  }
  try {
    const checked = check(LedgerPosition, JSON.parse(text));
    return checked.ok ? checked.value : "damaged";
  } catch {
    return "damaged";
  }
}

function checkHead(head: Head, events: readonly LedgerEvent[]): void {
  if (typeof head === "string") throw new LedgerError("head_mismatch", `${HEAD_FILE} is ${head}, so nothing proves that no events are missing at the end`);
  const { seq, hash } = head;
  if (seq >= events.length) throw new LedgerError("truncated", `the ledger ends at event ${events.length - 1}, but event ${seq} was recorded`);
  if (events[seq]!.hash !== hash) throw new LedgerError("head_mismatch", `event ${seq} is not the one ${HEAD_FILE} names`);
}

/** What a person has accepted, if it is what happened. Each kind of loss needs a consent of its own. */
function acceptance(head: Head, events: readonly LedgerEvent[], options: RecoverOptions): { by: Actor; facts: Partial<EventData<"ledger.recovered">> } | undefined {
  if (typeof head === "string") return options.acceptUnprovenEndBy && { by: options.acceptUnprovenEndBy, facts: { unprovenEnd: { head } } };
  if (head.seq < events.length) return undefined;
  return options.acceptLostEventsBy && { by: options.acceptLostEventsBy, facts: { lost: { from: events.length, head } } };
}

function readFile(dir: string, name: string): Uint8Array {
  try {
    return readFileSync(join(dir, name));
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") throw new LedgerError("missing", `there is no ledger in ${dir}`, { cause });
    throw cause;
  }
}
