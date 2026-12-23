// SPDX-License-Identifier: AGPL-3.0-only

import { type Ledger, LedgerError } from "@keraia/kernel/core";
import type { LedgerEvent } from "@keraia/schema";
import { refuse } from "../codes.ts";
import { factsOf } from "../fault.ts";
import type { Limits } from "../limits.ts";
import type { CommitOptions, DurableBatch, Log, ReadOnlyReason, Recorded, Steps, Transaction, Writer } from "../ports/index.ts";
import type { Ties } from "./contradictions.ts";
import type { Place } from "./place.ts";
import { PendingTransaction, type TransactionParts, withState } from "./transaction.ts";

/** What the kernel refuses before it writes, and what that says about the project. */
const LOST: Partial<Record<LedgerError["code"], ReadOnlyReason>> = { lock_lost: "lock_lost", foreign_write: "ledger_replaced" };

/** Nobody knows what is on the disk after a sync that failed, and the next one may succeed without it. So none may follow, whoever asked for this one. */
export class SyncError extends Error {
  override readonly name = "SyncError";
  /** Of the system, for whoever explains why a start failed. */
  readonly code: string | undefined;

  constructor(cause: unknown) {
    super("a sync failed", { cause });
    this.code = (cause as NodeJS.ErrnoException).code;
  }
}

/** A blob could not be stored. Only the store of the writer says so: a file that cannot be read is the fault of whoever needs it. */
export class StoreError extends Error {
  override readonly name = "StoreError";
}

const isDiskFull = ({ code }: NodeJS.ErrnoException): boolean => code === "ENOSPC" || code === "EDQUOT";

export interface WriterDeps {
  readonly parts: TransactionParts;
  readonly append: Ledger["append"];
  readonly ties: Ties;
  readonly place: Pick<Place, "lost">;
  readonly isHeld: () => boolean;
  readonly steps: Steps;
  readonly log: Log;
  readonly limits: Pick<Limits, "commandEvents" | "commandBytes">;
}

/** Keeps the rules of `Writer`: every step happens in this one call, in this order. */
export class LedgerWriter implements Writer {
  readonly #deps: WriterDeps;
  readonly #durable: ((batch: DurableBatch) => void)[] = [];
  readonly #failure: ((why: ReadOnlyReason) => void)[] = [];
  #state: "open" | "failed" | "closed" = "open";
  #busy = false;

  constructor(deps: WriterDeps) {
    this.#deps = deps;
  }

  onDurable(listener: (batch: DurableBatch) => void): void { this.#durable.push(listener); }
  onFailure(listener: (why: ReadOnlyReason) => void): void { this.#failure.push(listener); }

  commit<T>(decide: (tx: Transaction) => T, { command, human, only }: CommitOptions = {}): Recorded<T> {
    if (this.#busy) throw new Error("a commit was started inside another one");
    this.assertWritable();
    const { parts, steps, ties, limits } = this.#deps;
    this.#busy = true;
    try {
      steps.pass("commit.enter");
      const tx = new PendingTransaction(parts, { human: human?.actor, only });
      let value: T;
      try {
        // Commands of the document kernel store blobs in here.
        value = this.guard(() => decide(tx));
      } finally {
        tx.end();
      }
      if (typeof (value as PromiseLike<unknown> | undefined)?.then === "function") {
        (value as PromiseLike<unknown>).then(undefined, () => {});
        throw new Error("decide returned a promise; it has to be synchronous");
      }
      if (tx.events.length > limits.commandEvents) throw refuse("payload_too_large", { limit: limits.commandEvents });
      if (tx.events.length > 1 && !command) throw new Error("several events need a command, or a crash could leave the first ones alone");
      if (tx.events.length === 0) return { value, events: [], head: parts.ledger.head };
      ties.check(tx.events);
      const events = this.#append(tx, command);
      ties.learn(events);
      this.#publish(events);
      return { value, events, head: parts.ledger.head };
    } finally {
      this.#busy = false;
    }
  }

  /** Ends the writer if nothing can be recorded at this place any more. */
  look(): void {
    if (this.#state !== "open") return;
    const { place, isHeld } = this.#deps;
    const lost = place.lost() ?? (isHeld() ? undefined : "lock_lost");
    if (lost) this.#fail(lost);
  }

  /** Throws the refusal of whoever wants to write now, if that is not possible any more. */
  assertWritable(): void {
    this.look();
    if (this.#state === "closed") throw refuse("stopping");
    if (this.#state === "failed") throw refuse("read_only");
  }

  /** Runs something that comes before the append. If its error means that nothing can be recorded here any more, the writer ends and says so instead. */
  guard<T>(run: () => T): T {
    try {
      return run();
    } catch (error) {
      const why = this.#reasonOf(error);
      if (!why) throw error;
      this.#fail(why);
      throw refuse("read_only");
    }
  }

  #append(tx: PendingTransaction, command: CommitOptions["command"]): readonly LedgerEvent[] {
    const { append, steps, limits } = this.#deps;
    steps.pass("append.before");
    try {
      return append(tx.events, command);
    } catch (error) {
      const code = error instanceof LedgerError ? error.code : undefined;
      if (code === "too_large") throw refuse("payload_too_large", { limit: limits.commandBytes });
      if (code !== "write_failed") return this.guard(() => { throw error; });
      this.#fail(this.#reasonOf(error) ?? "write_failed");
      throw refuse("outcome_unknown");
    }
  }

  /** The place is asked first: whatever an error says, a folder that is gone is the reason a person can do something about. */
  #reasonOf(error: unknown): ReadOnlyReason | undefined {
    const lost = this.#deps.place.lost();
    if (lost) return lost;
    const chain: Error[] = [];
    for (let cause = error; cause instanceof Error; cause = cause.cause) chain.push(cause);
    if (chain.some(isDiskFull)) return "storage_full";
    if (chain.some((cause) => cause instanceof SyncError || cause instanceof StoreError)) return "write_failed";
    return chain.map((cause) => cause instanceof LedgerError && LOST[cause.code]).find(Boolean) || undefined;
  }

  #publish(events: readonly LedgerEvent[]): void {
    const { parts, steps } = this.#deps;
    steps.pass("publish.before");
    withState(parts.ledger, (state) => {
      for (const listener of this.#durable) this.#safely("listener_failed", () => listener({ events, state }));
    });
    steps.pass("publish.after");
  }

  #fail(why: ReadOnlyReason): void {
    this.#state = "failed";
    for (const listener of this.#failure) this.#safely("listener_failed", () => listener(why));
  }

  /** What is recorded stays recorded, whatever happens to those who hear of it. */
  #safely(code: string, run: () => void): void {
    try {
      run();
    } catch (error) {
      this.#deps.log.write("error", code, factsOf(error));
    }
  }

  close(): void {
    if (this.#state === "closed") return;
    this.#state = "closed";
    this.#deps.parts.ledger.close();
  }
}
