// SPDX-License-Identifier: AGPL-3.0-only

import type { Blobs, ReadOnlyReason, Recorded, State, Transaction } from "@keraia/host";
import type { BlobAddress, CommandId } from "@keraia/kernel/core";
import type { EventType, LedgerEvent, LedgerPosition, Ulid } from "@keraia/schema";
import type { Cursor } from "../contract/index.ts";
import type { HumanContext } from "./human.ts";

export interface CommitOptions {
  /** Needed for more than one event: only then a crash leaves all of them or none. */
  command?: CommandId;
  /** Without it an event with a human actor is refused, and with it only this person may be the actor. */
  human?: HumanContext;
  /** Other event types are refused, as a programming error. */
  only?: ReadonlySet<EventType>;
}

export interface DurableBatch {
  /** All events of one command, in order. */
  readonly events: readonly LedgerEvent[];
  /** The state right after them. Valid only inside the listener. */
  readonly state: State;
}

/**
 * WRITER. The only object that appends events; nothing else holds a `Ledger` for writing. Only CMD calls `commit`.
 *
 * Synchronous from the look at the state to the publication, so no other command can come in between and nobody
 * sees an event that is written and not synced. After the first failure it refuses for ever.
 */
export interface Writer {
  /**
   * Runs `decide` at the head, writes its events together, syncs, informs the listeners, returns.
   *
   * What it throws, and what is then in the ledger:
   * - whatever `decide` threw: nothing;
   * - `Refusal("payload_too_large")`, or an error that is no refusal, for events the ledger does not accept: nothing;
   * - `Refusal("read_only")`: nothing, because the writer had failed before or found that ledger or lock are not ours any more;
   * - `Refusal("stopping")`: nothing, the writer was closed;
   * - `Refusal("outcome_unknown")`: nobody knows before the next start.
   *
   * A commit inside `decide` or inside a listener is a programming error.
   */
  commit<T>(decide: (tx: Transaction) => T, options?: CommitOptions): Recorded<T>;
  /** Called once per command that recorded something, in ledger order, after its sync and before `commit` returns. An exception is logged and changes nothing. */
  onDurable(listener: (batch: DurableBatch) => void): void;
  /** Called once, at the first failure, before `commit` throws. */
  onFailure(listener: (why: ReadOnlyReason) => void): void;
  /** Closes the ledger and gives the lock back. Nothing can be committed afterwards. */
  close(): void;
}

/** WRITER, reading side. Everything here is durable. For READ, STREAM and CMD. */
export interface History {
  readonly head: LedgerPosition;
  /** Size of everything that is recorded. After a failed write the file may be longer. */
  readonly bytes: number;
  /** One position, no `await`. The state is valid only inside `build`. */
  read<T>(build: (state: State) => T): T;
  /** The event a cursor names, or `undefined` if this ledger never had it: malformed, beyond the end, or of another history. */
  find(cursor: Cursor): LedgerPosition | undefined;
  /**
   * Events after `seq`, in order and without a gap; `-1` begins with event 0. At least one if there is one, then as many as fit into
   * `maxBytes` of ledger lines. Empty exactly when `seq` is the head. Short enough to run on the event loop.
   */
  after(seq: number, maxBytes: number): readonly LedgerEvent[];
  /** What the command with this key recorded, also before a restart. */
  command(key: string): readonly LedgerEvent[] | undefined;
}

/** WRITER. `Blobs`, and what only HTTP needs. */
export interface BlobFiles extends Blobs {
  /**
   * The content as a file, for ranges of large blobs. Offsets count from the start of the content, without a salt.
   * Rejects with `BlobError("missing")`. The hash is **not** checked: compare `size` with what the ledger says, and use
   * `read` wherever something is decided by the bytes.
   */
  open(blob: BlobAddress): Promise<{ readonly size: number; slice(from: number, to: number): Blob }>;
}

/** What an open ledger gives to the other modules. */
export interface Records {
  readonly writer: Writer;
  readonly history: History;
  readonly blobs: BlobFiles;
  /** ID and name from event 0. */
  readonly project: { readonly id: Ulid; readonly name: string };
  /** How far a commit reaches before it is acknowledged. */
  readonly durability: "device" | "os";
  /**
   * For `Life.onWatch`: looks at what others can change without a command noticing, which is the place of the folder and
   * of the ledger, the lock, the free space and the clock. If nothing can be recorded there any more, `Writer.onFailure`
   * says why. `clockBehind`: the clock shows a time before an event that this server found or recorded (WRITER-20).
   */
  look(): { readonly diskLow: boolean; readonly clockBehind: boolean };
}

/** The lock of a project, before its ledger was read. */
export interface Held {
  /**
   * Checks every line, in slices between which the event loop runs, and calls `progress` after each: events checked and
   * events in the file. Throws `StartError` and has then changed nothing. What `progress` throws ends the check and
   * comes out here. In both cases the lock stays until `release`.
   */
  load(progress: (done: number, total: number) => void): Promise<Records>;
  /** Whether the lock is still ours, before and after `load`. Asks the disk. Without it another process may be the server by now. */
  isHeld(): boolean;
  /** Gives the lock back without having loaded, or after `load` has thrown. */
  release(): void;
}
