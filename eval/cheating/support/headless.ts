// SPDX-License-Identifier: AGPL-3.0-only

// The real loop, calls and tools of packages/host without a server, for a scripted model and for a real one. The journal
// keeps the rules of the one in packages/server: one command at a time, all events of a command or none, and no tool can
// record anything in the name of a person. Runs on Bun only, because the index of passages needs its SQLite.

import { type Ledger, KERNEL_ACTOR } from "../../../packages/kernel/src/core/index.ts";
import { createModelCalls } from "../../../packages/host/src/calls/index.ts";
import { type Loop, afterConfirmation, createLoop, generatorPrompt, openingEpoch, sessionsState } from "../../../packages/host/src/loop/index.ts";
import type { HostPorts, Journal, KernelScope, Recorded, SessionActivity, ShellPort, State, Tool, Transaction } from "../../../packages/host/src/ports.ts";
import type { Provider } from "../../../packages/providers/src/index.ts";
import type { LedgerEvent, NewEvent, Ulid } from "../../../packages/schema/src/index.ts";
import { type Desk, PERSON } from "./desk.ts";

export const WRITER_CONFIG = { models: { writer: { provider: "faux", model: "writer-1", family: "faux/a" } }, roles: { generator: "writer" } };

class Command implements Transaction {
  readonly events: NewEvent[] = [];
  readonly kernel: KernelScope;
  readonly #ledger: Ledger;

  constructor({ ledger, blobs, handles, runtime }: Desk) {
    this.#ledger = ledger;
    let hasAppended = false;
    const readable = () => {
      if (hasAppended) throw new Error("a kernel command read the ledger after it had appended");
      return ledger;
    };
    const collector: Pick<Ledger, "head" | "events" | "project" | "append" | "eventsOf"> = {
      get head() { return readable().head; }, get events() { return readable().events; }, eventsOf: (key) => readable().eventsOf(key), project: (projection) => readable().project(projection),
      append: (batch) => { this.append(...batch); hasAppended ||= batch.length > 0; return []; },
    };
    this.kernel = { ledger: collector as unknown as Ledger, blobs, handles, runtime };
  }

  get head() { return this.#ledger.head; }
  of: State["of"] = (projection) => this.#ledger.project(projection);
  append(...events: readonly NewEvent[]): void {
    for (const { type, actor } of events) if (actor.kind === "human") throw new Error(`${type} names a person, but no person asked for this`);
    this.events.push(...events);
  }
}

export interface HeadlessOptions {
  provider: Provider;
  /** Of the other modules, beside those of the loop. */
  tools?: (ports: HostPorts) => readonly Tool[];
  shell?: ShellPort;
  steps?: number;
}

const never = () => { throw new Error("this run has no such port"); };
/** Without a sandbox no command runs. The tools for files need the list of `work/` and nothing else. */
const noShell: ShellPort = { prepare: () => Promise.reject(Object.assign(new Error("no sandbox"), { code: "sandbox_unavailable" })), endLeftovers: async () => 0, files: async () => [] };

export class Headless {
  readonly desk: Desk;
  readonly loop: Loop;
  readonly ports: HostPorts;
  /** Errors that the loop has met. A test wants none. */
  readonly errors: string[] = [];
  session: Ulid | undefined;
  readonly #followers: ((events: readonly LedgerEvent[]) => void)[] = [];
  #last: Promise<unknown> = Promise.resolve();
  #activity: SessionActivity | undefined;
  #watch: (() => void) | undefined;

  constructor(desk: Desk, { provider, tools = () => [], shell = noShell, steps = 60 }: HeadlessOptions) {
    this.desk = desk;
    const journal: Journal = {
      read: (build) => build({ head: desk.ledger.head, of: (projection) => desk.ledger.project(projection) }),
      record: (decide, command) => {
        const work = this.#last.then((): Recorded<ReturnType<typeof decide>> => {
          const tx = new Command(desk);
          const value = decide(tx);
          const events = this.#append(tx.events, command);
          return { value, events, head: desk.ledger.head };
        });
        this.#last = work.catch(() => {});
        return work;
      },
      follow: (listener) => { this.#followers.push(listener); },
    };
    const partial: Omit<HostPorts, "calls"> = {
      clock: {
        now: () => Date.now(), monotonic: () => performance.now(), turn: () => new Promise((resolve) => { setImmediate(resolve); }),
        after: (ms, task) => { const timer = setTimeout(task, ms); return () => { clearTimeout(timer); }; },
      },
      random: desk.runtime.random, steps: { pass() {}, reach: async () => {} }, journal, shell,
      log: { write: (level, code, facts) => { if (level === "error") this.errors.push(`${code} ${JSON.stringify(facts ?? {})}`); } },
      blobs: { store: async (content, label) => desk.blobs.put(content, label), read: async (blob) => desk.blobs.get(blob) },
      live: { text() {}, progress() {}, session: (activity) => { this.#activity = activity; this.#watch?.(); } },
      life: { onLeaving() {}, upstream() {} }, models: { open: () => provider },
      jobs: { admit: never, start: never, inside: never, cancel: never }, net: { fetch: never } as unknown as HostPorts["net"], extractor: { extract: never }, checker: { identity: never, score: never },
    };
    this.ports = { ...partial, calls: createModelCalls(partial, { providerWaitMs: 300_000 }) };
    const contributed = tools(this.ports);
    this.loop = createLoop({ ...this.ports, tools: () => contributed }, { limits: { steps, sessionsRunning: 1, linesPerSection: 200 }, registries: ["openalex"], received: -1 });
    this.loop.start();
  }

  #append(batch: readonly NewEvent[], command?: Parameters<Journal["record"]>[1]): readonly LedgerEvent[] {
    if (batch.length === 0) return [];
    const events = this.desk.ledger.append(batch, command);
    setImmediate(() => { for (const follow of this.#followers) follow(events); });
    return events;
  }
  /** What a person does goes past the journal, as in the server. */
  asPerson(...events: NewEvent[]): readonly LedgerEvent[] { return this.#append(events); }

  /** Goes on from the session of the desk with this message of a person, and waits until the agent has nothing more to do. */
  async run(message: string): Promise<SessionActivity> {
    const { desk } = this;
    if (this.session === undefined) {
      const session = this.session = desk.id();
      const config = desk.ledger.project(sessionsState).configs.get(desk.project.configHash)!;
      const specs = this.loop.toolsFor(config, this.ports.shell !== noShell).map(({ spec }) => spec);
      const put = (text: string) => desk.blobs.put(text, { class: "public" });
      const parent = { session: desk.session, seq: desk.ledger.head.seq, isBranch: false };
      const started = { ...desk.facts(), continues: { session: parent.session, seq: parent.seq }, prompts: { generator: put(generatorPrompt(specs)) }, tools: { names: specs.map(({ name }) => name), schemas: put(JSON.stringify(specs)) } };
      const tx = new Command(desk);
      this.asPerson({ type: "session.started", actor: KERNEL_ACTOR, session, data: started }, openingEpoch(tx, session, started, parent));
      desk.session = session;
    }
    const over = this.#rest();
    this.asPerson({ type: "input.received", actor: PERSON, session: this.session, data: { text: desk.blobs.put(message, { class: "chat" }), mode: "queue", origin: "user" } });
    return over;
  }

  /** A person confirms the plan that the agent has proposed. */
  async confirmPlan(): Promise<SessionActivity> {
    const { desk } = this;
    const session = this.session!;
    const plan = [...desk.ledger.project(sessionsState).plans.values()].at(-1)!;
    const over = this.#rest();
    this.asPerson({ type: "plan.confirmed", actor: PERSON, session, data: { plan: plan.id, auto: false } }, { type: "session.resumed", actor: PERSON, session, data: { cause: "plan_confirmed" } }, ...afterConfirmation(new Command(desk), desk.ledger.project(sessionsState).sessions.get(session)!, plan.data, false));
    return over;
  }

  /** What a person says next: the answer to a question of the agent if there is one, else a message. */
  async say(message: string, option?: number): Promise<SessionActivity> {
    const { desk } = this;
    const { pause } = desk.ledger.project(sessionsState).sessions.get(this.session!)!;
    if (pause?.escalation === undefined && pause?.reason !== "plan_confirmation") {
      const over = this.run(message);
      if (pause) this.asPerson({ type: "session.resumed", actor: PERSON, session: this.session!, data: { cause: "input" } });
      return over;
    }
    if (pause.reason === "plan_confirmation") return this.confirmPlan();
    const [over, text] = [this.#rest(), desk.blobs.put(message, { class: "chat" })];
    this.asPerson(
      { type: "escalation.answered", actor: PERSON, session: this.session!, data: { escalation: pause.escalation!, answer: text, ...(option !== undefined && { option }) } },
      { type: "input.received", actor: PERSON, session: this.session!, data: { text, mode: "steer", origin: "escalation_answer" } },
      { type: "session.resumed", actor: PERSON, session: this.session!, data: { cause: "escalation_answered" } },
    );
    return over;
  }

  /** Resolves when the session has run and stands still again. */
  #rest(): Promise<SessionActivity> {
    return new Promise((resolve) => {
      let hasRun = false;
      this.#watch = () => {
        const { state } = this.#activity!;
        hasRun ||= state === "running";
        if (!hasRun || state === "running") return;
        this.#watch = undefined;
        // The driver looks at the ledger once more before it ends.
        setTimeout(() => resolve(this.#activity!), 0);
      };
    });
  }

  /** The calls of the agent and what it was told, in order. */
  calls(): { tool: string; end: string; content: string }[] {
    const { invocations } = this.desk.ledger.project(sessionsState);
    return [...invocations.values()].map(({ invocation: { tool, end } }) => ({ tool, end: end ? `${end.how}${end.reason === undefined ? "" : ` ${end.reason}`}` : "open", content: end?.content ? this.desk.blobs.getText(end.content) : "" }));
  }
}
