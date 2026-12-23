// SPDX-License-Identifier: AGPL-3.0-only

// What the tests of RUN share: the real server with the real loop and the real calls. The models have a script, the tools
// of the other modules are small ones made here, and a person acts through the socket like any client.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test as nodeTest } from "node:test";
import type { FauxProvider, FauxScript, FauxStep, FauxTurn } from "@keraia/providers";
import type { SessionRecord, SessionsState, Tool } from "@keraia/host";
import { ToolFailed, sessionsState, standingOf } from "@keraia/host";
import type { Handle, LedgerEvent, NewEvent, ProjectConfig, Ulid } from "@keraia/schema";
import { OneOf, Strict, Type } from "@keraia/schema";
import { Desk } from "../../../kernel/test/document/support/desk.ts";
import type { Parts } from "../../src/app.ts";
import type { Limits } from "../../src/limits.ts";
import { createOutside } from "../../src/outside/index.ts";
import { type CheckerPort, type Core, type CreateModule, HumanContext, cursorOf, type State, type Transaction } from "../../src/ports/index.ts";
import { createSessions } from "../../src/sessions/index.ts";
import { createStart } from "../../src/start/index.ts";
import { type ScriptedModels, scriptedModels } from "../support/models.ts";
import { ledgerOf } from "../support/project.ts";
import { type TestSeams, testSeams } from "../support/seams.ts";
import { type TestServer, startTestServer } from "../support/server.ts";
import { type Hold, StepControl } from "../support/steps.ts";
import { within } from "../support/wait.ts";
import { copyOf } from "./copies.ts";
import { assertLaws } from "./laws.ts";

/** A scenario waits for many commits, and the machine may be busy. What never comes is reported by `Scene.until` long before. */
export const test = (name: string, run: () => Promise<void>): void => { void nodeTest(name, { timeout: 180_000 }, run); };

// ---- what the model says

export type Request = FauxProvider["requests"][number];
export const text = (words: string): FauxTurn => ({ steps: [{ text: words }] });
export type Call = readonly [tool: string, given?: Record<string, unknown>];
export const calls = (...asked: Call[]): FauxTurn => ({ steps: asked.map(([call, given = {}]): FauxStep => ({ call, arguments: given })) });

export const PLAN = { question: "Does retrieval help?", scope: { registries: ["openalex"], include: [], exclude: [] }, outline: [{ section: "results", title: "Results" }] };
/** For a session that begins with a plan which confirms itself: what `Scene.planned` needs before the script of a test. */
export const READY: FauxTurn[] = [{ steps: [{ call: "propose_plan", arguments: PLAN }] }, { steps: [{ text: "Ready." }] }];
export const planned = (question = PLAN.question): Call => ["propose_plan", { ...PLAN, question }];
export const wrote = (body: string, more: Record<string, unknown> = {}): Call => ["write_section", { section: "results", title: "Results", body, ...more }];
/** A statement of the author. It needs no source and fails no check of the kernel. */
export const STATEMENT = "We compare only published systems.";

/** Everything a request says, one string per message. */
export const said = ({ messages }: Pick<Request, "messages">): string[] => messages.map((message) => (message.role === "tool" ? message.results.map(({ text: result }) => result).join("\n") : message.role === "user" ? message.text : `${message.text}${(message.toolCalls ?? []).map(({ name }) => `[${name}]`).join("")}`));
/** The newest handle of a kind that a request holds. */
export function handleIn(request: Pick<Request, "messages">, prefix: "e" | "s" | "q" | "c"): Handle {
  const found = said(request).join("\n").match(new RegExp(`\\b${prefix}:[0-9a-hjkmnp-tv-z]{5}\\b`, "g"))?.at(-1);
  assert.ok(found, `no ${prefix}: in ${said(request).join("\n")}`);
  return found as Handle;
}
/** A paraphrase of the paper of `scriptedTools`. */
export const paraphrase = (handle: Handle): string => `Dense retrieval gains 9 to 19 points [[${handle} "largely by 9%-19%"]].`;

/** A model that finds out from each request what is left to do, whatever has happened before. */
export function agent(request: Request): FauxTurn {
  const all = said(request).join("\n");
  if (request.toolChoice === "none") return text("I stopped here.");
  if (request.system.includes("No plan is confirmed yet")) return calls(planned());
  if (!/\bs:[0-9a-z]{5}\b/.test(all)) return calls(["search", { query: "dense retrieval" }]);
  if (!/\be:[0-9a-z]{5}\b/.test(all)) return calls(["read", { source: handleIn(request, "s") }], ["find", { query: "gain" }], ["find", { query: "loss" }]);
  if (!/Section results is recorded|results\n- c:/.test(all)) return calls(wrote(`${paraphrase(handleIn(request, "e"))}\n${STATEMENT}`));
  if (!/The document is submitted|was submitted/.test(all)) return calls(["submit", {}]);
  return text("The document is done.");
}
export const always = (turn: FauxScript[number], times = 400): FauxScript => Array.from({ length: times }, () => turn);

// ---- tools of the other modules

export const PAPER = "We evaluate on open-domain question answering. Dense retrieval outperforms a strong Lucene-BM25 system largely by 9%-19% absolute in terms of top-20 passage retrieval accuracy, and it helps our end-to-end system to establish a new state of the art on multiple benchmarks.";

/** The desk of the kernel's own tests, writing into a command of this server. */
export const deskIn = (tx: Pick<Transaction, "kernel">, session: Ulid): Desk => Object.assign(Object.create(Desk.prototype) as Desk, { project: tx.kernel, runtime: tx.kernel.runtime, session });

export interface Tools {
  readonly tools: Tool[];
  /** What really ran, in order. */
  readonly ran: { tool: string; arguments: Record<string, unknown>; session: Ulid }[];
  /** Stops the next call of a tool in the middle of its work. */
  hold(tool: string): Hold;
}

export function scriptedTools({ deaf = [] }: { /** These do not look at the signal. */ deaf?: readonly string[] } = {}): Tools {
  const steps = new StepControl();
  const ran: Tools["ran"] = [];
  const tool = (name: string, parameters: Record<string, ReturnType<typeof Type.String> | ReturnType<typeof Type.Optional>>, finish: (tx: Transaction, session: Ulid, given: Record<string, unknown>) => { content: string; sources?: ["doi:10.1000/dense"] }): Tool => ({
    spec: { name, description: name, parameters: Strict(parameters) as unknown as Record<string, unknown> },
    async run({ arguments: given, session, signal }) {
      ran.push({ tool: name, arguments: given as Record<string, unknown>, session });
      const work = steps.reach(name);
      if (deaf.includes(name)) await work;
      else {
        await Promise.race([work, new Promise((_, reject) => { signal.addEventListener("abort", () => reject(new ToolFailed("aborted", "The person stopped this call.")), { once: true }); })]);
      }
      return (tx) => ({ output: { ran: name }, ...finish(tx, session, given as Record<string, unknown>) });
    },
  });
  const query = { query: Type.String({ minLength: 1 }) };
  return {
    ran, hold: (name) => steps.hold(name),
    tools: [
      tool("search", query, (tx, session, given) => {
        const desk = deskIn(tx, session);
        return { content: `${desk.search(String(given["query"]))} found ${desk.show({ kind: "work", id: "doi:10.1000/dense" }, "s")}` };
      }),
      tool("read", { source: Type.String() }, (tx, session) => ({ content: `${deskIn(tx, session).paper({ text: PAPER }).join(" ")} ${PAPER}`, sources: ["doi:10.1000/dense"] })),
      tool("find", query, () => ({ content: "Nothing was found." })),
      tool("web_search", query, () => ({ content: "One page." })),
      tool("shell", { command: Type.String() }, () => ({ content: "exit 0" })),
      tool("ws_write", { path: Type.String(), mode: Type.Optional(OneOf("new", "append")) as never }, () => ({ content: "written" })),
    ],
  };
}

// ---- the server

export interface SceneOptions {
  root?: string;
  /** Of the model `gen`, one turn per request; a function answers all of them. */
  script?: FauxScript | ((request: Request) => FauxTurn);
  /** Of the model that checks, for a scene with the real `audit`. */
  checks?: FauxScript;
  audit?: CreateModule;
  /** All modules as app.ts has them, without stand-ins. There is no `core` then. */
  isWhole?: boolean;
  /** Something between the server and the models. */
  wrap?: (models: ScriptedModels) => ScriptedModels;
  /** A checker is somebody whose verdicts the test gives itself. */
  checker?: boolean;
  settings?: (config: ProjectConfig) => ProjectConfig;
  policy?: (policy: Core["site"]["policy"]) => Core["site"]["policy"];
  /** The ledger came from another machine, and a person has accepted it. */
  isReceived?: boolean;
  tools?: Tools;
  limits?: Partial<Limits>;
  seams?: TestSeams;
  sandbox?: boolean;
  /** The model that runs here, for the role `minicheck`. */
  local?: CheckerPort;
  parts?: Partial<Parts>;
  prompts?: Record<string, string>;
  /** Tokens. */
  window?: number;
}

export interface Scene extends TestServer {
  readonly core: Core;
  readonly models: ScriptedModels;
  readonly tools: Tools;
  events(): LedgerEvent[];
  of<T extends LedgerEvent["type"]>(type: T, session?: Ulid): LedgerEvent<T>[];
  /** Types of the events from `seq` on, in short. */
  types(from?: number): string[];
  read<T>(build: (state: State) => T): T;
  record(session: Ulid): SessionRecord;
  text(blob: { sha256: string; class: string }): Promise<string>;
  /** What the generator was sent. */
  requests(): readonly Request[];

  create(body?: Record<string, unknown>): Promise<Ulid>;
  say(session: Ulid, words: string, mode?: "queue" | "steer"): Promise<{ input: Ulid; blockedBy: string | null }>;
  /** A session whose plan is confirmed already and that waits for a message. */
  planned(words?: string): Promise<Ulid>;
  confirm(plan?: Ulid, edits?: Record<string, unknown>): Promise<void>;
  abort(session: Ulid, turn?: Ulid): Promise<{ changed: boolean }>;
  /** A person does something for which another module has the command. */
  person(act: (tx: Transaction, actor: Extract<NewEvent["actor"], { kind: "human" }>) => void): readonly LedgerEvent[];
  verdict(claim: Handle, verdict: "pass" | "fail" | "inconclusive"): Promise<void>;

  /** Runs `act` once, in the moment in which such an event is recorded and before anybody can act on it. */
  once<T extends LedgerEvent["type"]>(type: T, act: () => void, fits?: (event: LedgerEvent<T>) => boolean): void;
  until(holds: (scene: Scene) => boolean, what?: string): Promise<void>;
  /** Until the session has this state and nobody works on it any more. */
  rests(session: Ulid, state: "idle" | "paused" | "ended", reason?: string): Promise<void>;
  /** Lets everything that is already due happen. */
  quiet(): Promise<void>;
  /** What a killed process leaves: the folder as it is now, without the socket. */
  crash(): string;
}

const model = (name: string, window = 200_000): ProjectConfig["models"][string] => ({ provider: "openai-chat", model: name, base_url: "http://127.0.0.1:9/v1", capabilities: { tools: true, structured_output: "json_schema", context_window: window, max_output: 8_000 } });
const person = HumanContext.of({ username: "reader" });

const withSettings = ({ settings = (config) => config, policy = (given) => given, checker = false, window, isReceived = false }: SceneOptions): typeof createStart => (deps) => {
  const start = createStart(deps);
  return {
    ...start,
    inspect(folder) {
      const site = start.inspect(folder);
      const roles = { ...site.config.roles, generator: "gen", ...(checker && { checker: "check" }) };
      return { ...site, ...(isReceived && { received: { origin: "elsewhere", until: cursorOf(ledgerOf(site.root).at(-1)!) } }), policy: policy(site.policy), config: settings({ ...site.config, models: { gen: model("gen-1", window), other: model("gen-2"), check: model("check-1") }, roles }) };
    },
  };
};

const none = () => ({});
let copies = 0;

/** The parts of the server that a scene replaces. A server of its own process takes them as well. */
export function partsOf(options: SceneOptions = {}): { parts: Partial<Parts>; models: ScriptedModels; tools: Tools; core(): Core } {
  const { script = agent, tools = scriptedTools(), sandbox = true, window = 200_000 } = options;
  const capabilities = { tools: true, structured_output: "json_schema", context_window: window, max_output: 8_000 } as const;
  const own = (name: string, turns: FauxScript) => ({ script: turns, options: { model: name, family: "faux/a", capabilities } });
  const { wrap = (given) => given } = options;
  const models = wrap(scriptedModels({ gen: own("gen-1", typeof script === "function" ? always(script) : script), other: own("gen-2", always(agent)), check: own("check-1", options.checks ?? []) }));
  let core!: Core;
  return {
    models, tools, core: () => core,
    parts: {
      createStart: withSettings(options),
      outside: (around) => {
        const outside = createOutside(around);
        return { ...outside, models, ...(options.local && { checker: options.local }), shell: { ...outside.shell, sandbox: async () => (sandbox ? { active: true, kind: "sandbox-exec", version: "1" } as const : { active: false, kind: "none" } as const) } };
      },
      ...(!options.isWhole && { modules: {
        read: none, http: none, workspace: none, settings: none, review: none, audit: options.audit ?? (() => ({ prompts: { checker: "Judge.", ...options.prompts } })), build: none, release: none, bundle: none, sources: () => ({ tools: tools.tools }),
        sessions: (given: Core) => createSessions(core = given),
      } satisfies Parts["modules"] }),
      ...options.parts,
    },
  };
}

export async function scene(options: SceneOptions = {}): Promise<Scene> {
  const { parts, models, tools, core: coreOf } = partsOf(options);
  const server = await startTestServer({
    ...(options.root !== undefined && { root: options.root }), limits: options.limits ?? {}, parts,
    // A copy of a project goes on with the ledger of another folder, and must not make its IDs again.
    seams: options.seams ?? testSeams(`scene ${copies += 1}`),
  });
  const core = coreOf();
  const { history, writer } = server.records;
  const listeners = new Set<() => void>();
  writer.onDurable(() => { for (const listener of listeners) listener(); });
  const events = () => [...history.after(-1, Number.POSITIVE_INFINITY)];
  const { client } = server;

  const made: Scene = {
    ...server, core, models, tools, events,
    of: (type, session) => events().filter((event) => event.type === type && (session === undefined || event.session === session)) as never,
    types: (from = 0) => events().filter(({ seq }) => seq >= from).map(({ type }) => type),
    read: (build) => history.read(build),
    record: (session) => history.read((state) => (state.of(sessionsState) as SessionsState).sessions.get(session)!),
    text: async (blob) => new TextDecoder().decode(await server.records.blobs.read(blob as never)),
    requests: () => models.requests("gen"),

    async create(body = {}) {
      return (await client.call("createSession", { body: { document: "review", ...body } })).ok().session.session;
    },
    async say(session, words, mode = "queue") { return (await client.call("sendInput", { params: { session }, body: { text: words, mode } })).ok(); },
    async planned(words = "Write about retrieval.") {
      const session = await made.create({ autoConfirmPlan: true });
      await made.say(session, words);
      await made.rests(session, "idle");
      return session;
    },
    async confirm(plan = made.of("plan.recorded").at(-1)!.data.plan, edits = {}) { (await client.call("confirmPlan", { params: { plan }, body: edits })).ok(); },
    async abort(session, turn = turnOf(made, session)) { return (await client.call("abortTurn", { params: { session }, body: { turn: turn! } })).ok(); },
    person: (act) => writer.commit((tx) => act(tx, person.actor), { human: person, command: { key: randomUUID(), fingerprint: `hmac-sha256:${"0".repeat(64)}` } }).events,
    async verdict(claim, verdict) {
      const { session } = made.of("claim.asserted").at(-1)!;
      await core.journal.record((tx) => { deskIn(tx, session!).verdict(claim, "M-SUPPORT-CHECK", verdict); });
    },

    once(type, act, fits = () => true) {
      let isDone = false;
      writer.onDurable(({ events: batch }) => {
        if (isDone || !batch.some((event) => event.type === type && fits(event as never))) return;
        isDone = true;
        act();
      });
    },
    until: (holds, what = "it") => within(new Promise<void>((resolve) => {
      const look = () => {
        if (!holds(made)) return;
        listeners.delete(look);
        clearInterval(ticks);
        resolve();
      };
      // Not everything that a test waits for is recorded.
      const ticks = setInterval(look, 5);
      listeners.add(look);
      look();
    }), () => `${what} did not happen; ledger: ${made.types().slice(-60).join(" ")}; log: ${JSON.stringify(server.seams.log.entries)}; steps: ${server.seams.steps.passed.slice(-20).join(" ")}`),
    async rests(session, state, reason) {
      await made.until(() => { const now = standing(made, session); return now.state === state && (reason === undefined || now.reason === reason); }, `${state} ${reason ?? ""}`);
      await made.quiet();
      const now = standing(made, session);
      assert.deepEqual([now.state, ...(reason === undefined ? [] : [now.reason])], [state, ...(reason === undefined ? [] : [reason])], made.types().join(" "));
    },
    async quiet() {
      // Sockets, blobs and the microtasks between them. The length of the ledger says whether anything goes on.
      for (let [calm, seq] = [0, -1]; calm < 6; calm += 1) {
        await new Promise((resolve) => { setTimeout(resolve, 1); });
        if (history.head.seq !== seq) [calm, seq] = [0, history.head.seq];
      }
    },
    crash: () => copyOf(server.root),
  };
  return made;
}

/** A provider refuses a history in which a call has no result, a result no call, or anything stands between the two. */
export function assertAcceptable({ messages }: Pick<Request, "messages">): void {
  assert.equal(messages[0]?.role, "user", "a history begins with a message to the model");
  for (const [at, message] of messages.entries()) {
    const asked = message.role === "assistant" ? (message.toolCalls ?? []).map(({ id }) => id) : [];
    const next = messages[at + 1];
    if (asked.length > 0) assert.deepEqual(next?.role === "tool" ? next.results.map(({ id }) => id) : next?.role, asked, "every call has its result, at once and in order");
    if (message.role === "tool") assert.ok(messages[at - 1]?.role === "assistant", "results without calls");
    if (message.role === "assistant") assert.notEqual(next?.role, "assistant", "two answers in a row");
  }
}

/** The ledger of a scene after its server has ended, with every law checked over it. */
export async function ended(scene: Scene): Promise<LedgerEvent[]> {
  await scene.stop();
  scene.requests().forEach(assertAcceptable);
  const events = ledgerOf(scene.root);
  assertLaws(events);
  return events;
}

export function standing(scene: Scene, session: Ulid): { state: string; reason?: string } {
  const activity = scene.record(session);
  if (activity.ended) return { state: "ended" };
  if (activity.pause) return { state: "paused", reason: activity.pause.reason };
  return { state: activityOfTurn(scene, session) === undefined ? "idle" : "running" };
}
const activityOfTurn = (scene: Scene, session: Ulid): Ulid | undefined => scene.read((state) => { const now = standingOf((state.of(sessionsState) as SessionsState).sessions.get(session)!, -1); return now.state === "running" ? now.turn : undefined; });
export const turnOf = activityOfTurn;
