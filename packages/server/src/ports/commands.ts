// SPDX-License-Identifier: AGPL-3.0-only

import type { Journal, Recovery, State, Transaction } from "@keraia/host";
import type { CommandId } from "@keraia/kernel/core";
import type { Actor, LedgerEvent } from "@keraia/schema";
import type { Body, CommandOperation, Cursor, Ok, Params } from "../contract/index.ts";
import type { HumanContext } from "./human.ts";

/** A request after everything that can be said without the ledger has been checked. */
export interface CommandRequest<Op extends CommandOperation> {
  readonly operation: Op;
  readonly params: Params<Op>;
  /** Checked against the contract, defaults filled in, otherwise exactly what was sent. */
  readonly body: Body<Op>;
  /** For a job that records its first event later: pass it to `Journal.record`. */
  readonly command: CommandId;
  /** The person for operations marked `x-keraia-acts-as: human`, otherwise the kernel. Put it into the events. */
  readonly actor: Actor;
}

/** Distributes over unions, so that a body with alternatives keeps them. */
type Without<T, K extends string> = T extends unknown ? Omit<T, K> : never;
/** What a handler says of the answer; CMD adds `changed` and `cursor`. */
export type CommandBody<Op extends CommandOperation> = Without<Ok<Op>, "changed" | "cursor">;

/** The answer of a command that recorded nothing. */
export interface Unrecorded<Op extends CommandOperation> {
  /**
   * `false`: the requested state held already. `true`: something began that the ledger does not show, such as a build
   * or a stop. CMD then remembers the answer with its key until the process ends.
   */
  changed: boolean;
  body: CommandBody<Op>;
}

/**
 * One command of the API, written by the module that owns the operation. CMD calls the parts in this order, each at
 * most once per request; a repetition of a recorded key calls only `answer`.
 */
export interface CommandHandler<Op extends CommandOperation, Prepared = void> {
  /**
   * Slow work whose result the decision needs: storing blobs, hashing, reading files. It may run although the command
   * is refused afterwards, so it must leave nothing behind but unreferenced blobs. The later commands of the same session
   * wait for it, a stop among them.
   */
  prepare?(request: CommandRequest<Op>): Promise<Prepared>;
  /**
   * Whether what `prepare` has found can still be decided on. Asked right before `decide`; as long as it says no,
   * `prepare` runs again. For what is not in the ledger and can change while others are decided, such as the settings.
   */
  holds?(prepared: Prepared): boolean;
  /** Checks all preconditions against the state at the head and appends the events (`return tx.append(…)`), or throws a `Refusal`. */
  decide(tx: Transaction, request: CommandRequest<Op>, prepared: Prepared): Unrecorded<Op> | void;
  /**
   * The answer, made from the recorded events alone: right after the commit, or days later for a client that repeats
   * the key. IDs have to come from `events`. `state` may be newer than they are.
   */
  answer(events: readonly LedgerEvent[], state: State, request: CommandRequest<Op>): CommandBody<Op>;
  /** Once, after the events are durable and published and before the answer: wake a session, start a job. Must not throw and not commit. */
  committed?(events: readonly LedgerEvent[], request: CommandRequest<Op>): void;
  /**
   * For stops. `decide` then also runs while the server is `read_only`, and must not append. If the commit itself finds
   * out that nothing can be written, it is called once more.
   */
  readonly evenReadOnly?: true;
}

/** A request as HTTP hands it over: admitted, routed, parsed as JSON, not yet compared with the contract. */
export interface IncomingCommand<Op extends CommandOperation = CommandOperation> {
  readonly operation: Op;
  readonly params: Params<Op>;
  readonly body: unknown;
  /** Values of `Idempotency-Key` and `X-Keraia-Seen`, or `null`. */
  readonly key: string | null;
  readonly seen: string | null;
}

export interface CommandAnswer<Op extends CommandOperation = CommandOperation> {
  readonly body: CommandBody<Op> & { changed: boolean; cursor: Cursor };
  /** The answer to an earlier request with this key; nothing was done now. */
  readonly replayed: boolean;
}

/** CMD. The only way from a request, a tool or a job to a commit. */
export interface Commands {
  /**
   * In this order: form of the key, the key (repetition, reuse, still running, closed by `getCommand`), the cursor,
   * shape of the body, `read_only`, `prepare`, the decisions of those that came before (commands of the same session, or
   * decisions of people), `holds`, `decide` and commit, `committed`, `answer`.
   *
   * `human` is there exactly for operations marked `x-keraia-acts-as: human`; anything else is a programming error.
   * Resolves only after the events are durable. Rejects with a `Refusal`, or with another error for a fault of the
   * server. The caller may go away at any time; the command runs to its end.
   */
  run<Op extends CommandOperation, P>(handler: CommandHandler<Op, P>, incoming: IncomingCommand<Op>, human: HumanContext | null): Promise<CommandAnswer<Op>>;
  /**
   * Whether an earlier request with this key was recorded, is running or has an unknown outcome. HTTP asks before it
   * refuses a request that never came as far as `run`, because `applied: "no"` speaks for all attempts with the key.
   */
  knows(key: string): boolean;
  /** For the server's own work. */
  readonly journal: Journal;
  /** Step 7 of the start. Refuses every event type that is not on the list of CMD-09. */
  recover(recovery: Recovery): Promise<void>;
}
