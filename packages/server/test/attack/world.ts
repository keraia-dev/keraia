// SPDX-License-Identifier: AGPL-3.0-only

// A server, some clients and a seed. Every step of the server that can wait does wait, and the seed says what happens
// next: which step goes on, who sends what, whether time passes, a sync fails or the server stops. One thing happens at
// a time, and the next one only when nothing moves any more, so a run depends on its seed and can be repeated.
//
// What has to hold is checked at every answer against the file of the ledger, and once more after a restart.

import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { KERNEL_ACTOR, type Projection } from "@keraia/kernel/core";
import type { LedgerEvent } from "@keraia/schema";
import { createCommands } from "../../src/commands/index.ts";
import { type CommandOperation, OPERATIONS, type OperationId } from "../../src/contract/index.ts";
import { LIMITS } from "../../src/limits.ts";
import { type CommandHandler, type Core, type CreateModule, type Steps, cursorOf } from "../../src/ports/index.ts";
import { EXAMPLES } from "../commands/support.ts";
import { hasLock, recoveriesOf } from "../life/support.ts";
import { checkAnswer } from "../support/check.ts";
import { ledgerOf } from "../support/project.ts";
import { type TestSeams, testSeams } from "../support/seams.ts";
import type { TestServer } from "../support/server.ts";
import type { StepControl } from "../support/steps.ts";
import type { StreamReader } from "../support/stream.ts";
import { within } from "../support/wait.ts";
import { modules, sendInput } from "../writer/modules.ts";
import { type ManyClaims, copyOf, eventsFile, withCore } from "../writer/support.ts";

/** Numbers that depend on the seed alone (mulberry32). */
class Dice {
  #state: number;
  constructor(seed: number) { this.#state = seed; }

  roll(): number {
    this.#state = (this.#state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(this.#state ^ (this.#state >>> 15), 1 | this.#state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  }
  below(count: number): number { return Math.floor(this.roll() * count); }
  one<T>(list: readonly T[]): T { return list[this.below(list.length)]!; }
  chance(of: number): boolean { return this.roll() < of; }
}

/** Where a command or a stop can wait. */
const HELD = /^(command\.validated|blob\.written|respond\.before|stop\..+)$/;

/** The steps at which the server waits, until somebody lets one of them go on. */
class Held implements Steps {
  readonly waiting: { readonly step: string; go(error?: Error): void }[] = [];
  #isOpen = true;

  pass(): void {}
  reach(step: string): Promise<void> {
    if (this.#isOpen || !HELD.test(step)) return Promise.resolve();
    return new Promise((resolve, reject) => { this.waiting.push({ step, go: (error) => (error ? reject(error) : resolve()) }); });
  }
  close(): void { this.#isOpen = false; }
  open(): void {
    this.#isOpen = true;
    for (const { go } of this.waiting.splice(0)) go();
  }
}

interface Request { readonly operation: CommandOperation; readonly params?: Record<string, string>; /** As text it is sent as it is. */ readonly body: object | string }

interface Answer {
  readonly status: number;
  readonly replayed: boolean;
  readonly code?: string;
  readonly applied?: string;
  readonly changed?: boolean;
  /** What it says about the ledger, if it says that something was recorded. */
  readonly cursor?: string;
}

/** One request of a client. Several have the same key. */
interface Attempt {
  readonly number: number;
  readonly key: string;
  readonly request: Request;
  readonly life: number;
  /** Its place among all requests that came as far as CMD. */
  arrived?: number;
  /** CMD is done with it, and whether this attempt did what the key stands for. */
  settled: boolean;
  executed: boolean;
  answer?: Answer;
  /** The client or the server went away, so nobody hears the answer. */
  isLost: boolean;
}

/** So small that a few clients reach every one of them. */
const SMALL = { requests: 4, reservedRequests: 2, bufferedFrames: 6 };
const STREAMS = 3;
/** Events that each command records. */
const RECORDS: Partial<Record<CommandOperation, number>> = { changeGlossary: 1, sendInput: 2, recordDecisions: 1, abortTurn: 1 };
const abort = EXAMPLES.find(({ operation }) => operation === "abortTurn")!;

const terms: Projection<Set<string>> = { init: () => new Set(), on: { "glossary.updated": (state, { data }) => { for (const term of data.added) state.add(term); } } };
/** Records nothing if the term is there already. */
const changeGlossary: CommandHandler<"changeGlossary"> = {
  decide(tx, { body: { add = [] }, actor }) {
    const added = add.filter((term) => !tx.of(terms).has(term));
    return added.length === 0 ? { changed: false, body: GLOSSARY } : tx.append({ type: "glossary.updated", actor, data: { added, removed: [] } });
  },
  answer: () => GLOSSARY,
};
const GLOSSARY = { glossary: [], affected: { claims: [], more: false } };

/** A stop as RUN writes it: recorded if that is possible, and done in any case. */
const abortTurn = (core: Core): CommandHandler<"abortTurn"> => ({
  evenReadOnly: true,
  decide: (tx, { params: { session } }) => (core.life.status.state === "read_only"
    ? { changed: true, body: abort.answer as never }
    : tx.append({ type: "session.paused", actor: KERNEL_ACTOR, session, data: { reason: "user" } })),
  answer: () => abort.answer as never,
});

export class World {
  readonly #seed: number;
  readonly #dice: Dice;
  readonly #project: ManyClaims;
  readonly #trace: string[] = [];
  readonly #attempts: Attempt[] = [];
  /** Somebody was told that nothing is recorded for a key. Then nothing that was sent up to that moment may record it. */
  readonly #denials: { readonly key: string; readonly upTo: number; readonly why: string }[] = [];
  readonly #readers = new Set<{ readonly stream: StreamReader; readonly from: number }>();

  // The present server, which is one of several.
  #life = -1;
  #held!: Held;
  #seams!: TestSeams;
  #server!: TestServer & { core: Core };
  #stopping: Promise<void> | undefined;
  /** A sync will fail, or has. */
  #isBroken = false;
  /** The last thing that happened was a mistake in a handler. */
  #breaks = false;
  /** Keys that this server has called `not_recorded`, and the last attempt before that. */
  readonly #closed = new Map<string, number>();

  #arrivals = 0;
  #sending: Attempt | undefined;
  readonly #unjudged = new Set<Attempt>();
  #mistake: unknown;

  /** `template` is copied, so that many worlds can begin with it. */
  constructor(seed: number, template: ManyClaims) {
    this.#seed = seed;
    this.#dice = new Dice(seed);
    this.#project = { ...template, root: copyOf(template.root) };
  }

  /** Starts, lets so many things happen, restarts now and then, and looks at what is left in the end. */
  async run(things: number): Promise<void> {
    await this.#start();
    for (let count = 0; count < things; count++) {
      await this.#act();
      await this.#settle();
      if (this.#stopping && this.#dice.chance(0.15)) await this.#restart();
    }
    await this.#restart();
    await this.#checkEnd();
    this.#held.open();
    await this.#server.stop();
  }

  async #start(): Promise<void> {
    this.#life++;
    this.#held = new Held();
    // Another sequence for each start, as two processes would have. No two events may get the same ID.
    this.#seams = { ...testSeams(`${this.#seed} ${this.#life}`), steps: this.#held as unknown as StepControl };
    this.#stopping = undefined;
    this.#isBroken = false;
    this.#closed.clear();
    const observed: typeof createCommands = (deps) => {
      const commands = createCommands(deps);
      return { ...commands, run: (handler, incoming, human) => this.#observe(commands.run(handler, incoming, human)) };
    };
    const sessions = (core: Core) => ({ routes: { sendInput: { command: sendInput(core) }, abortTurn: { command: abortTurn(core) } } });
    const review: CreateModule = (core) => { const { routes } = modules.review(core); return { routes: { ...routes, changeGlossary: { command: changeGlossary } } }; };
    this.#server = await withCore({
      root: this.#project.root, seams: this.#seams, limits: { ...SMALL, published: { ...LIMITS.published, streams: STREAMS } },
      parts: { createCommands: observed, modules: { ...modules, sessions, review } },
    });
    this.#held.close();
    this.#trace.push(`server ${this.#life} starts`);
  }

  /** CMD has got the request that was sent last. */
  async #observe<T extends { readonly replayed: boolean }>(running: Promise<T>): Promise<T> {
    const attempt = this.#sending!;
    attempt.arrived = this.#arrivals++;
    try {
      const answer = await running;
      attempt.executed = !answer.replayed;
      return answer;
    } finally {
      attempt.settled = true;
    }
  }

  async #act(): Promise<void> {
    this.#breaks = false;
    const actions: readonly [weight: number, () => Promise<void> | void][] = [
      [30, () => this.#release()],
      [18, () => this.#send(`key-${this.#attempts.length}-0123456789`, this.#newRequest())],
      [10, () => this.#repeat()],
      [6, () => this.#ask()],
      [4, () => this.#passTime()],
      [4, () => this.#ownWork()],
      [6, () => this.#listen()],
      [this.#isBroken ? 0 : 0.7, () => this.#breakSync()],
      [this.#stopping ? 0 : 0.8, () => this.#stop()],
    ];
    let place = this.#dice.roll() * actions.reduce((sum, [weight]) => sum + weight, 0);
    const [, action] = actions.find(([weight]) => (place -= weight) < 0)!;
    await action();
  }

  #newRequest(): Request {
    const { session, claims } = this.#project;
    const params = { session };
    return this.#dice.one<() => Request>([
      () => ({ operation: "changeGlossary", body: { add: [`Term ${this.#dice.below(40)}`] } }),
      () => ({ operation: "sendInput", params, body: { text: `Message ${this.#attempts.length}`, mode: this.#dice.one(["queue", "steer"]) } }),
      () => ({ operation: "sendInput", params, body: this.#dice.one([{ text: "The mode is missing" }, "{"]) }),
      () => ({ operation: "recordDecisions", body: { decisions: [{ decision: "reject", claim: this.#dice.one(claims).id, version: 1 }] } }),
      () => ({ operation: "abortTurn", params, body: abort.body }),
    ])();
  }

  /** Mostly one of the last, because that is where something can still be under way. */
  #anyAttempt(): Attempt { return this.#dice.one(this.#dice.chance(0.8) ? this.#attempts.slice(-5) : this.#attempts); }

  async #repeat(): Promise<void> {
    if (this.#attempts.length === 0) return;
    const { key, request } = this.#anyAttempt();
    // Sometimes the client is wrong and means something else by the same key.
    await this.#send(key, this.#dice.chance(0.2) ? this.#newRequest() : request);
  }

  async #send(key: string, request: Request): Promise<void> {
    const attempt: Attempt = { number: this.#attempts.length, key, request, life: this.#life, settled: false, executed: false, isLost: false };
    const taken = this.#taken();
    this.#attempts.push(attempt);
    this.#unjudged.add(attempt);
    this.#trace.push(`${attempt.number}: ${request.operation} with ${key}`);
    this.#sending = attempt;
    const hangUp = new AbortController();
    void this.#call(request.operation, request, key, hangUp.signal).then(
      (answer) => {
        attempt.answer = answer;
        this.#trace.push(`${attempt.number} gets ${answer.code ?? answer.cursor ?? "nothing new"}`);
      },
      (error: Error) => {
        attempt.isLost = true;
        // Without a server, or over a connection to the one before, a request does not arrive. One that did has an answer.
        const wasDelivered = attempt.arrived !== undefined || (!this.#stopping && this.#life === 0);
        if (wasDelivered && !hangUp.signal.aborted) this.#mistake ??= error;
      },
    );
    await this.#until(() => attempt.arrived !== undefined || attempt.answer !== undefined || attempt.isLost, `${attempt.number} arrives`);
    if (attempt.answer?.code === "overloaded") {
      const places = SMALL.requests + (OPERATIONS.get(request.operation)!.reserved ? SMALL.reservedRequests : 0);
      this.#check(taken >= places, `${attempt.number} is one too many, although only ${taken} of ${places} places are taken`);
    }
    if (!attempt.answer && this.#dice.chance(0.08)) {
      this.#trace.push(`${attempt.number} hangs up`);
      hangUp.abort();
    }
  }

  /** Places of the server that requests hold now. */
  #taken(): number { return this.#attempts.filter(({ life, arrived, settled }) => life === this.#life && arrived !== undefined && !settled).length; }

  /** Like a well-behaved client. The answer is compared with the contract. */
  async #call(id: OperationId, { params = {}, body }: Partial<Request>, key: string, signal?: AbortSignal): Promise<Answer & { said: Record<string, unknown> }> {
    const operation = OPERATIONS.get(id)!;
    const path = operation.path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(params[name]!));
    const headers = body === undefined ? {} : { "Content-Type": "application/json", "Idempotency-Key": key, "X-Keraia-Seen": cursorOf(this.#ledger[0]!) };
    const response = await this.#server.client.send(operation.method, path, headers, typeof body === "object" ? JSON.stringify(body) : body, signal);
    const said = await response.json() as Record<string, unknown>;
    checkAnswer(operation, operation.method, response.status, response.headers, said);
    const { error, changed, recorded = true, cursor } = said as { error?: { code: string; applied: string }; changed?: boolean; recorded?: boolean; cursor?: string };
    return { status: response.status, replayed: response.headers.get("idempotency-replayed") === "true", ...error, ...(changed !== undefined && { changed }), ...(changed && recorded && { cursor: cursor! }), said };
  }

  #release(): void {
    const { waiting } = this.#held;
    if (waiting.length === 0) return;
    const [next] = waiting.splice(this.#dice.below(waiting.length), 1);
    const breaks = this.#breaks = next!.step === "command.validated" && this.#dice.chance(0.04);
    this.#trace.push(`${next!.step} ${breaks ? "breaks" : "goes on"}`);
    next!.go(breaks ? new Error("a mistake in a handler") : undefined);
  }

  /** `getCommand`, about a key that was sent before. */
  async #ask(): Promise<void> {
    if (this.#attempts.length === 0 || this.#stopping) return;
    const { key } = this.#anyAttempt();
    const { status, code, said: { state, cursor } } = await this.#call("getCommand", { params: { key } }, "");
    if (status !== 200) return this.#check(code === "overloaded", `getCommand answers ${code}`);
    this.#trace.push(`${key} is ${state}`);
    const last = this.#eventsOf(key).at(-1);
    if (state === "recorded") this.#check(last !== undefined && cursor === cursorOf(last), `${key} is called recorded at ${cursor}`);
    if (state === "not_recorded") {
      this.#deny(key, "getCommand said not_recorded");
      this.#closed.set(key, this.#attempts.length - 1);
    }
    const here = this.#attempts.filter((attempt) => attempt.key === key && attempt.life === this.#life);
    if (state === "unknown") this.#check(this.#isBroken || here.some(({ settled, arrived }) => arrived !== undefined && !settled), `${key} is unknown although nothing is under way`);
  }

  /** Not much while the server stops, because it does not wait for ever. */
  #passTime(): void {
    const ms = this.#stopping ? 1 : this.#dice.one([1, 900, 2_500, 5_000]);
    const sleeps = this.#dice.chance(0.2);
    this.#trace.push(`${ms} ms ${sleeps ? "asleep" : ""}`);
    if (sleeps) this.#seams.clock.stall(ms);
    this.#seams.clock.advance(sleeps ? 0 : ms);
  }

  /** The generator or a job records something in between. Both end with the first stages of a stop. */
  async #ownWork(): Promise<void> {
    if (this.#stopping) return;
    this.#trace.push("own work");
    try {
      await this.#server.core.journal.record((tx) => tx.append({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: [`Own ${this.#dice.below(1_000)}`], removed: [] } }));
    } catch (error) {
      this.#check(this.#isBroken, `own work fails: ${(error as Error).message}`);
    }
  }

  async #listen(): Promise<void> {
    if (this.#stopping) return;
    const [reader] = this.#readers;
    if (reader && this.#dice.chance(0.7)) {
      const { stream, from } = reader;
      // What a failed write has left in the file was never published.
      if (!this.#isBroken) {
        const { seq } = this.#ledger.at(-1)!;
        if ((stream.ledger.at(-1)?.data.seq ?? from) < seq) await stream.until("ledger", ({ data }) => data.seq >= seq);
        this.#trace.push(`a stream has read up to ${seq}`);
      }
      if (this.#dice.chance(0.3)) {
        stream.close();
        this.#readers.delete(reader);
      }
    } else if (this.#readers.size < STREAMS - 1) {
      // One place is left for a stream whose end the server has not heard of yet.
      const from = this.#dice.chance(0.5) || this.#isBroken ? undefined : this.#dice.one(this.#ledger);
      if (this.#taken() >= SMALL.requests) return;
      this.#readers.add({ stream: await this.#server.client.stream(from ? cursorOf(from) : "start"), from: from?.seq ?? -1 });
      this.#trace.push(`a stream begins after ${from?.seq ?? "nothing"}`);
    }
  }

  #breakSync(): void {
    this.#trace.push("the next sync fails");
    this.#seams.sync.failNext();
    this.#isBroken = true;
  }

  #stop(): void {
    this.#trace.push("the server is told to stop");
    this.#stopping = this.#server.stop();
    this.#stopping.catch(() => {});
  }

  /** Lets everything go on, so that nobody may be left without an answer. Then the next server takes over. */
  async #restart(): Promise<void> {
    if (!this.#stopping) this.#stop();
    this.#held.open();
    let isOver = false;
    const ended = this.#stopping!.finally(() => { isOver = true; });
    ended.catch(() => {});
    // The server gives up with clients that do not read. A little at a time, so that everybody else can keep pace.
    while (!isOver) {
      this.#seams.clock.advance(10);
      await new Promise((resolve) => { setTimeout(resolve, 2); });
    }
    await ended;
    await this.#until(() => this.#attempts.every(({ answer, isLost }) => answer || isLost), "everybody gets an answer");
    await this.#settle();
    this.#check(!hasLock(this.#project.root), "the lock is still there");
    const { seq } = this.#ledger.at(-1)!;
    for (const { stream, from } of this.#readers) {
      await stream.rest();
      this.#check(stream.frames.at(-1)?.event === "bye", "a stream ends without a word");
      // One that was still reading what is old goes on with the next server.
      const isLive = stream.frames.some(({ event }) => event === "caught_up") && !stream.frames.some(({ event }) => event === "behind");
      this.#check(!isLive || this.#isBroken || (stream.ledger.at(-1)?.data.seq ?? from) === seq, `a stream ends before event ${seq}`);
    }
    this.#readers.clear();
    await this.#start();
  }

  /** Until nothing moves any more: every request waits at a step or for another one, or its answer has arrived. */
  async #settle(): Promise<void> {
    const isOnItsWay = ({ settled, answer, isLost }: Attempt) => settled && !answer && !isLost;
    do {
      for (let turns = 0; turns < 2; turns++) await this.#seams.clock.turn();
      await this.#until(() => !this.#attempts.some(isOnItsWay), "an answer arrives");
      for (let turns = 0; turns < 2; turns++) await this.#seams.clock.turn();
    } while (this.#attempts.some(isOnItsWay));
    if (this.#mistake) this.#fail(String((this.#mistake as Error).stack));
    for (const attempt of this.#unjudged) {
      if (!attempt.answer && !attempt.isLost) continue;
      this.#unjudged.delete(attempt);
      if (attempt.answer) this.#judge(attempt, attempt.answer);
    }
  }

  /** What an answer says has to be what the file says. */
  #judge({ number, key, request, life, arrived }: Attempt, { status, cursor, applied, code }: Answer): void {
    const events = this.#eventsOf(key);
    if (cursor !== undefined) {
      this.#check(events.length > 0 && cursor === cursorOf(events.at(-1)!), `${number} was told ${cursor}, and the ledger has ${events.length} events of ${key}`);
      for (const other of this.#attempts) if (other.key === key && other.answer?.cursor) this.#check(JSON.stringify(other.request) === JSON.stringify(request), `${key} stands for two requests`);
    }
    if (applied === "no") this.#deny(key, `${number} got ${code}`);
    // An accepted command is neither dropped by a stop nor hit by a fault of something else.
    if (code === "stopping") this.#check(arrived === undefined || this.#isBroken, `${number} was accepted, and the stop has dropped it`);
    if (code === "internal") this.#check(this.#breaks, `${number} fails for no reason`);
    if (code === "read_only" || code === "outcome_unknown") this.#check(this.#isBroken, `${number} gets ${code} although every write has succeeded`);
    const done = this.#attempts.filter((attempt) => attempt.key === key && attempt.life === life && attempt.executed && attempt.answer?.changed);
    this.#check(done.length <= 1, `${key} was carried out ${done.length} times`);
    if (status < 300 && life === this.#life) this.#check(!(number > (this.#closed.get(key) ?? Infinity)), `${number} was carried out, although ${key} was called not recorded`);
  }

  #deny(key: string, why: string): void {
    this.#check(this.#eventsOf(key).length === 0, `${key}: ${why}, and it is in the ledger`);
    this.#denials.push({ key, upTo: this.#attempts.length - 1, why });
  }

  async #checkEnd(): Promise<void> {
    const events = this.#ledger;
    assert.deepEqual(events.map(({ seq }) => seq), events.map((_, index) => index));
    this.#check(recoveriesOf(events) === 0, "a stop in good order looks like a crash");
    const commands = Map.groupBy(events.filter(({ command }) => command?.key.startsWith("key-")), ({ command }) => command!.key);
    for (const [key, own] of commands) {
      const sent = this.#attempts.filter((attempt) => attempt.key === key);
      // A command whose sync failed was carried out by nobody, and may be there all the same.
      const by = sent.find((attempt) => attempt.executed && attempt.answer?.cursor === cursorOf(own.at(-1)!)) ?? sent.find(({ executed, isLost }) => executed && isLost);
      const { request: { operation } } = by ?? sent[0]!;
      if (by) this.#check(own.length === RECORDS[operation], `${key} has ${own.length} events`);
      for (const { upTo, why } of this.#denials.filter((denial) => denial.key === key)) this.#check(!by || by.number > upTo, `${by?.number} has recorded ${key}, although before that ${why}`);
      // The next server says the same.
      const told = sent.find(({ answer }) => answer?.cursor);
      if (told) {
        const again = await this.#call(told.request.operation, told.request, key);
        this.#check(again.cursor === told.answer!.cursor && again.replayed, `${key} has another answer after the restart: ${JSON.stringify(again)}`);
      }
    }
    // One queue for the session and one for the decisions.
    for (const queue of [["sendInput", "abortTurn"], ["recordDecisions"]]) {
      const arrivals = [...commands].flatMap(([key, own]) => this.#attempts.filter((attempt) => attempt.key === key && attempt.executed && attempt.answer?.cursor === cursorOf(own.at(-1)!) && queue.includes(attempt.request.operation)).map(({ arrived }) => arrived!));
      this.#check(arrivals.every((arrived, index) => index === 0 || arrived > arrivals[index - 1]!), `${queue.join(" and ")} are not in the order of their arrival: ${arrivals.join(", ")}`);
    }
  }

  #read = { size: -1, events: [] as LedgerEvent[] };
  get #ledger(): readonly LedgerEvent[] {
    const { size } = statSync(eventsFile(this.#project.root));
    if (size !== this.#read.size) this.#read = { size, events: ledgerOf(this.#project.root) };
    return this.#read.events;
  }
  #eventsOf(key: string): LedgerEvent[] { return this.#ledger.filter(({ command }) => command?.key === key); }

  #until(holds: () => boolean, what: string): Promise<void> {
    return within((async () => { while (!holds()) await this.#seams.clock.turn(); })(), () => `not in time: ${what}. ${this.#story}`);
  }
  get #story(): string { return `Seed ${this.#seed}: ${this.#trace.join("; ")}`; }
  #fail(what: string): never { return assert.fail(`${what}. ${this.#story}`); }
  #check(holds: boolean, what: string): void { if (!holds) this.#fail(what); }
}
