// SPDX-License-Identifier: AGPL-3.0-only

// CMD. The only caller of Writer.commit. What a key stands for is in the ledger; this process adds only what the ledger
// cannot show: requests on their way, keys that were closed, and commands that left no event.

import { type CommandId, KERNEL_ACTOR, newUlid } from "@keraia/kernel/core";
import type { LedgerPosition } from "@keraia/schema";
import { refuse } from "../codes.ts";
import { CONTRACT, type CommandOperation, type CommandOutcome, OPERATIONS, contract } from "../contract/index.ts";
import { NoDescriptor } from "../fault.ts";
import type { Limits } from "../limits.ts";
import { type CommandAnswer, type CommandBody, type CommandHandler, type CommandRequest, type Commands, type History, type HumanContext, type IncomingCommand, type Journal, type Life, type Module, Refusal, type Transaction, type Unrecorded, type Writer, cursorOf } from "../ports/index.ts";
import type { Seams } from "../seams.ts";
import { fingerprint, internalFingerprint } from "./keys.ts";
import { Order } from "./order.ts";
import { OWN_EVENTS, RECOVERY_EVENTS, closing, ownWork, under } from "./permissions.ts";

export interface CommandDeps extends Pick<Seams, "clock" | "random" | "steps"> {
  readonly writer: Writer;
  readonly history: History;
  readonly life: Pick<Life, "status">;
  /** Keys the fingerprints. */
  readonly secret: Uint8Array;
  readonly limits: Pick<Limits, "repeatWaitMs">;
}

/** An answer the ledger cannot give, because the command left no event. */
interface Remembered {
  readonly fingerprint: string;
  readonly answer: CommandAnswer;
  /** The operation has events, so a job it began may still record its first one under this key. */
  readonly mayRecord: boolean;
}

export function createCommands(deps: CommandDeps): Commands & Module {
  const { writer, history, life, secret, steps, clock, random, limits } = deps;
  /** Requests on their way, by key. */
  const running = new Map<string, { command: CommandId; done: Promise<CommandAnswer> }>();
  /** Commands that did something the ledger does not show. */
  const unrecorded = new Map<string, Remembered>();
  /** Keys whose write failed: whether they count is known after the next start. */
  const doubtful = new Set<string>();
  /** Keys that were called `not_recorded`. A set for the life of the process: a request on its way to it ends with it. */
  const closed = new Set<string>();
  const order = new Order();

  const readOnly = () => life.status.state === "read_only";

  async function run<Op extends CommandOperation, P>(handler: CommandHandler<Op, P>, incoming: IncomingCommand<Op>, human: HumanContext | null): Promise<CommandAnswer<Op>> {
    const { operation, params, body, key, seen } = incoming;
    const { actsAsHuman } = OPERATIONS.get(operation)!;
    if (actsAsHuman !== (human !== null)) throw new Error(`${operation} ${actsAsHuman ? "needs a person who asked" : "is not for a person to sign"}`);
    if (key === null || contract.problems(CONTRACT.headers.key, key).length > 0) throw refuse("idempotency_key_invalid");
    let print: CommandId["fingerprint"] | undefined;
    // Made when somebody asks for it: a body that the contract refuses can be so long that this alone takes 200 ms.
    const command: CommandId = { key, get fingerprint() { return print ??= fingerprint(secret, operation, params, body); } };
    // The actor in the request is decided by the contract, so no handler can choose it.
    const request: CommandRequest<Op> = { operation, params, body: body as CommandRequest<Op>["body"], command, actor: human?.actor ?? KERNEL_ACTOR };

    if (closed.has(key)) throw refuse("idempotency_key_reused");
    const earlier = running.get(key);
    if (earlier) {
      if (earlier.command.fingerprint !== command.fingerprint) throw refuse("idempotency_key_reused");
      return { body: (await withinRepeatWait(earlier.done) as CommandAnswer<Op>).body, replayed: true };
    }
    if (doubtful.has(key)) throw refuse("outcome_unknown");
    const known = repeat(handler, request);
    if (known) return known;

    const done = first(handler, request, seen, human);
    running.set(key, { command, done });
    try {
      return await done;
    } catch (error) {
      if (error instanceof Refusal && error.code === "outcome_unknown") doubtful.add(key);
      throw error;
    } finally {
      running.delete(key);
    }
  }

  function withinRepeatWait(done: Promise<CommandAnswer>): Promise<CommandAnswer> {
    return new Promise((resolve, reject) => {
      const cancel = clock.after(limits.repeatWaitMs, async () => {
        // A machine that slept wakes up with this timer, although the answer may be there.
        await clock.turn();
        reject(refuse("command_in_progress"));
      });
      done.then(resolve, reject).finally(cancel);
      steps.pass("command.attached");
    });
  }

  function repeat<Op extends CommandOperation, P>(handler: CommandHandler<Op, P>, request: CommandRequest<Op>): CommandAnswer<Op> | undefined {
    const { key } = request.command;
    const remembered = unrecorded.get(key);
    const events = history.command(key);
    const recordedPrint = remembered?.fingerprint ?? events?.[0]?.command?.fingerprint;
    if (recordedPrint === undefined) return undefined;
    if (recordedPrint !== request.command.fingerprint) throw refuse("idempotency_key_reused");
    if (remembered) return { ...(remembered.answer as CommandAnswer<Op>), replayed: true };
    return history.read((state) => answered(handler.answer(events!, state, request), true, events!.at(-1)!, true));
  }

  async function first<Op extends CommandOperation, P>(handler: CommandHandler<Op, P>, request: CommandRequest<Op>, seen: string | null, human: HumanContext | null): Promise<CommandAnswer<Op>> {
    const { turn, leave } = order.arrive(queueOf(request));
    let answer: CommandAnswer<Op>;
    try {
      const decoded = checked(handler, request, seen);
      await steps.reach("command.validated");
      let prepared = (await handler.prepare?.(decoded)) as P;
      await turn;
      while (handler.holds?.(prepared) === false) prepared = (await handler.prepare!(decoded)) as P;
      answer = decided(handler, decoded, prepared, human);
    } catch (error) {
      // Blobs come before the append, so this attempt has recorded nothing, and the next one may find a descriptor (LIFE-09).
      if (error instanceof NoDescriptor && "overloaded" in OPERATIONS.get(request.operation)!.errors) throw refuse("overloaded");
      throw error;
    } finally {
      leave();
    }
    await steps.reach("respond.before");
    return answer;
  }

  /** Everything that can be refused at the arrival. Returns the request with its defaults. */
  function checked<Op extends CommandOperation, P>(handler: CommandHandler<Op, P>, request: CommandRequest<Op>, seen: string | null): CommandRequest<Op> {
    if (seen === null || contract.problems(CONTRACT.headers.cursor, seen).length > 0) throw refuse("invalid_cursor");
    if (!history.find(seen)) throw refuse("history_diverged", { head: cursorOf(history.head) });
    const schema = OPERATIONS.get(request.operation)!.body!;
    const problems = contract.problems(schema, request.body);
    if (problems.length > 0) throw refuse("invalid_request", { fields: problems.slice(0, 20) });
    if (readOnly() && !handler.evenReadOnly) throw refuse("read_only");
    return { ...request, body: contract.withDefaults({ $ref: schema }, request.body) as CommandRequest<Op>["body"] };
  }

  /** Looks at the state of the server again, because it may have changed during `prepare`, and once more if the commit itself found out. */
  function decided<Op extends CommandOperation, P>(handler: CommandHandler<Op, P>, request: CommandRequest<Op>, prepared: P, human: HumanContext | null): CommandAnswer<Op> {
    if (!readOnly()) {
      try {
        return committed(handler, request, prepared, human);
      } catch (error) {
        if (!(error instanceof Refusal && error.code === "read_only")) throw error;
      }
    }
    if (!handler.evenReadOnly) throw refuse("read_only");
    // A server that stops does not become `read_only`, so the handler could not tell. Its stop ends the same work.
    if (!readOnly()) throw refuse("stopping");
    return withoutLedger(handler, request, prepared);
  }

  function committed<Op extends CommandOperation, P>(handler: CommandHandler<Op, P>, request: CommandRequest<Op>, prepared: P, human: HumanContext | null): CommandAnswer<Op> {
    // The contract lists what each command may record, so clients can rely on it and an unexpected event is a mistake here.
    const only = new Set(OPERATIONS.get(request.operation)!.events);
    const { value, events, head } = writer.commit((tx) => handler.decide(tx, request, prepared), { command: request.command, only, ...(human && { human }) });
    if (events.length > 0) {
      if (value) throw new Error(`${request.operation} appended events and returned an answer for a command that recorded nothing`);
      handler.committed?.(events, request);
      return history.read((state) => answered(handler.answer(events, state, request), true, head, false));
    }
    if (!value) throw new Error(`${request.operation} neither appended an event nor said that nothing was recorded`);
    return remember(request, value.changed, answered<Op>(value.body, value.changed, head, false));
  }

  /** A stop has to work when nothing can be written. */
  function withoutLedger<Op extends CommandOperation, P>(handler: CommandHandler<Op, P>, request: CommandRequest<Op>, prepared: P): CommandAnswer<Op> {
    const refuseWrite = (): never => { throw new Error(`${request.operation} tried to record something in read_only`); };
    return history.read((state) => {
      const tx: Transaction = { head: state.head, of: (projection) => state.of(projection), append: refuseWrite, get kernel() { return refuseWrite(); } };
      const value = handler.decide(tx, request, prepared) as Unrecorded<Op> | undefined;
      if (!value) throw new Error(`${request.operation} did not answer in read_only`);
      const body = value.changed ? { ...value.body, recorded: false } : value.body;
      return remember(request, value.changed, answered<Op>(body, value.changed, state.head, false));
    });
  }

  function remember<Op extends CommandOperation>({ operation, command }: CommandRequest<Op>, changed: boolean, answer: CommandAnswer<Op>): CommandAnswer<Op> {
    if (changed) unrecorded.set(command.key, { fingerprint: command.fingerprint, answer, mayRecord: OPERATIONS.get(operation)!.events.length > 0 });
    return answer;
  }

  /** What became of a key. `not_recorded` closes it, so that a request which arrives after this answer cannot make it untrue. */
  function outcome(key: string): CommandOutcome {
    if (doubtful.has(key)) return { state: "unknown" };
    const last = history.command(key)?.at(-1);
    if (last) return { state: "recorded", cursor: cursorOf(last), at: last.ts };
    if (closed.has(key)) return { state: "not_recorded" };
    if (running.has(key) || unrecorded.get(key)?.mayRecord || readOnly()) return { state: "unknown" };
    closed.add(key);
    return { state: "not_recorded" };
  }

  const journal: Journal = {
    read: (build) => history.read(build),
    async record(decide, command) {
      if (readOnly()) throw refuse("read_only");
      if (command && closed.has(command.key)) throw refuse("idempotency_key_reused");
      return writer.commit((tx) => decide(under(ownWork, tx)), { command: command ?? ownCommand(), only: OWN_EVENTS });
    },
    // Not inside the commit, where nobody may record, and in the order of the commits.
    follow(listener) { writer.onDurable(({ events }) => queueMicrotask(() => listener(events))); },
  };

  const ownCommand = (): CommandId => {
    const key = `kernel-${newUlid({ now: () => clock.now(), random })}`;
    return { key, fingerprint: internalFingerprint(secret, key) };
  };

  return {
    run,
    knows: (key) => running.has(key) || doubtful.has(key) || unrecorded.has(key) || history.command(key) !== undefined,
    journal,
    async recover(recovery) {
      if (recovery.before) await history.read((state) => recovery.before!(state));
      await steps.reach(`recovery.${recovery.name}`);
      writer.commit((tx) => recovery.closing(under(closing, tx)), { command: ownCommand(), only: RECOVERY_EVENTS });
    },
    routes: { getCommand: { answer: ({ params }) => outcome(params.key) } },
  };
}

/**
 * Commands of one session are decided in the order in which they arrived, however long each prepares, and so are decisions
 * about claims. A branch is a session of its own, and a stop must not wait until everything is there that it needs.
 */
const queueOf = ({ operation, params }: CommandRequest<CommandOperation>): string | undefined =>
  "session" in params && operation !== "branchSession" ? params.session : operation === "recordDecisions" ? operation : undefined;

const answered = <Op extends CommandOperation>(body: CommandBody<Op>, changed: boolean, at: LedgerPosition, replayed: boolean): CommandAnswer<Op> =>
  ({ body: { ...body, changed, cursor: cursorOf(at) } as CommandAnswer<Op>["body"], replayed });
