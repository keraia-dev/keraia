// SPDX-License-Identifier: AGPL-3.0-only

// Commands and what became of them (README 4.2). A key stands for one intention of the person. "Not recorded" is said
// only when it is certain; until then a command is `unclear`, and the server is asked as soon as there is one.

import { randomUUID } from "node:crypto";
import type { Body, CommandOperation, CommandOutcome, Cursor, Ok, Params, Ulid } from "../contract/index.ts";
import type { Limits } from "../limits.ts";
import type { Clock } from "../ports/index.ts";
import { type ApiError, ClientError, type Problem } from "./problem.ts";
import { type Reply, type Request, problemOf, requestOf } from "./wire.ts";

/** `x-keraia-approval`: each needs a key press for exactly what is on the screen, so none is ever sent a second time. */
export const APPROVALS: ReadonlySet<CommandOperation> = new Set<CommandOperation>(["applySettings", "confirmPlan", "recordDecisions", "signRelease"]);
/** The server asks to send the same again after a while. */
export const WAITS: ReadonlySet<string> = new Set(["overloaded", "starting", "command_in_progress"]);
/** Reasons not to send that end by themselves. */
const PASSING: ReadonlySet<string> = new Set(["not_connected", "catching_up"]);
/** Between two questions what became of a key. */
const ASK_AGAIN_MS = 1_000;

export interface CommandInput<Op extends CommandOperation> {
  readonly params?: Params<Op>;
  /** Without the fields that have a default. */
  readonly body?: Partial<Body<Op>>;
  /** Give one to repeat a command of an earlier run of a program. Otherwise each call is an intention of its own. */
  readonly key?: string;
}

export type Outcome<Op extends CommandOperation> =
  /**
   * The command counts. `answer` is missing for an approval whose answer was lost. It says what was true at its `cursor`,
   * and of a `replayed` one only the IDs, `changed` and `cursor` may be used: read again whatever you want to show.
   */
  | { readonly state: "done"; readonly changed: boolean; readonly cursor: Cursor; readonly answer?: Ok<Op>; readonly replayed: boolean }
  /** It does not, and never will under this key. Without `error` the request was lost on its way. */
  | { readonly state: "not_recorded"; readonly error?: Problem }
  /** Nobody could be asked before this client was closed. */
  | { readonly state: "unclear" };

/** A command on its way, for the screen: as long as it is `unclear` the words are "may have been recorded". */
export interface OpenCommand {
  readonly key: string;
  readonly operation: CommandOperation;
  readonly since: number;
  isUnclear: boolean;
}

/** What sending needs of the connection. */
export interface Line {
  readonly isConnected: boolean;
  readonly isReadOnly: boolean;
  readonly instance: Ulid | undefined;
  /** The last event this client has applied. */
  readonly seen: Cursor | undefined;
  /** Why this command may not be sent now, or `undefined`. */
  blocks(operation: CommandOperation): Problem | undefined;
  request(request: Request, waitMs: number): Promise<Reply>;
  /** Waits. Fails when the client is closed. */
  until(holds: () => boolean): Promise<void>;
  pause(ms: number): Promise<void>;
  /** The server has another ledger than the one this client followed. */
  diverged(): void;
  changed(): void;
}

export interface SendingDeps {
  readonly line: Line;
  readonly clock: Clock;
  readonly random: () => number;
  readonly limits: Pick<Limits, "answerMs" | "attempts" | "reconnectMs">;
}

export class Sending {
  readonly #deps: SendingDeps;
  readonly open = new Map<string, OpenCommand>();

  constructor(deps: SendingDeps) {
    this.#deps = deps;
  }

  /** Resolves when it is certain what became of the command, which may be after a restart of the server. */
  async send<Op extends CommandOperation>(operation: Op, { params, body = {}, key = randomUUID() }: CommandInput<Op> = {}): Promise<Outcome<Op>> {
    if (this.open.has(key)) throw new Error("this key is already on its way");
    const { line, clock } = this.#deps;
    const command: OpenCommand = { key, operation, since: clock.now(), isUnclear: false };
    this.open.set(key, command);
    line.changed();
    try {
      return await this.#carryOut<Op>(command, { ...requestOf(operation, params), body: JSON.stringify(body) });
    } catch (error) {
      if (!(error instanceof ClientError)) throw error;
      return command.isUnclear ? { state: "unclear" } : { state: "not_recorded", error: error.problem };
    } finally {
      this.open.delete(key);
      line.changed();
    }
  }

  async #carryOut<Op extends CommandOperation>(command: OpenCommand, request: Request): Promise<Outcome<Op>> {
    const { line, limits, random } = this.#deps;
    const { operation } = command;
    for (let left = APPROVALS.has(operation) ? 0 : limits.attempts - 1; ; left--) {
      const blocked = line.blocks(operation);
      if (blocked) return command.isUnclear ? this.#ask(command, request) : { state: "not_recorded", error: blocked };
      const reply = await this.#once(command, request);
      if (reply.kind === "answer") return doneBy<Op>(reply);
      const error = reply.kind === "error" ? reply.error : undefined;
      if (error?.applied === "no") {
        if (error.code === "history_diverged") line.diverged();
        return { state: "not_recorded", error };
      }
      // An attempt that did nothing says nothing about the ones before it.
      if (error?.applied !== "not_by_this_attempt") this.#doubt(command);
      const isWait = error !== undefined && WAITS.has(error.code);
      if (left > 0 && (isWait || !error)) {
        await line.pause(isWait ? patience(error, limits, random) : random() * limits.reconnectMs);
        // One key has one effect, so what got no answer can be sent again, as soon as everything is there.
        await line.until(() => !PASSING.has(line.blocks(operation)?.code ?? ""));
        continue;
      }
      return command.isUnclear ? this.#ask(command, request) : { state: "not_recorded", error: problemOf(reply as Exclude<Reply, { kind: "answer" }>) };
    }
  }

  #once({ key }: OpenCommand, request: Request): Promise<Reply> {
    const { line, limits } = this.#deps;
    return line.request({ ...request, headers: { "Content-Type": "application/json", "Idempotency-Key": key, "X-Keraia-Seen": line.seen ?? "" } }, limits.answerMs);
  }

  #doubt(command: OpenCommand): void {
    command.isUnclear = true;
    this.#deps.line.changed();
  }

  /** Asks until the server knows. After a failed write only its successor does. */
  async #ask<Op extends CommandOperation>(command: OpenCommand, request: Request): Promise<Outcome<Op>> {
    const { line, limits } = this.#deps;
    for (;;) {
      await line.until(() => line.isConnected);
      const { instance } = line;
      const reply = await line.request(requestOf("getCommand", { key: command.key }), limits.answerMs);
      const outcome = reply.kind === "answer" ? reply.body as CommandOutcome : undefined;
      if (outcome?.state === "not_recorded") return { state: "not_recorded" };
      if (outcome?.state === "recorded") {
        // For the IDs in its answer. The key is in the ledger, so this cannot do anything a second time.
        const again = APPROVALS.has(command.operation) ? undefined : await this.#once(command, request);
        return again?.kind === "answer" ? doneBy<Op>(again) : { state: "done", changed: true, cursor: outcome.cursor!, replayed: true };
      }
      if (outcome && line.isReadOnly) await line.until(() => line.instance !== instance);
      else await line.pause(ASK_AGAIN_MS);
    }
  }
}

function doneBy<Op extends CommandOperation>({ body, headers }: Extract<Reply, { kind: "answer" }>): Outcome<Op> {
  const answer = body as Ok<Op> & { changed: boolean; cursor: Cursor };
  return { state: "done", changed: answer.changed, cursor: answer.cursor, answer, replayed: headers.get("Idempotency-Replayed") === "true" };
}

/** As long as the server has asked for, and a random part of it, so that not everybody comes back at once. */
export const patience = ({ retryAfterMs }: Pick<ApiError, "retryAfterMs">, { reconnectMs }: Pick<Limits, "reconnectMs">, random: () => number): number => (retryAfterMs ?? reconnectMs) * (1 + random());
