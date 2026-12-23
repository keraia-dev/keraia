// SPDX-License-Identifier: AGPL-3.0-only

// What the tests of AUDIT share: a project with paraphrases that another part of the kernel wrote, models with a script,
// and the real server with the real calls in between. A crash is a copy of the folder, taken in the moment of a commit:
// that is what SIGKILL leaves, and it can be taken after every single event.

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { VERIFIER_PROMPT } from "@keraia/host";
import { newUlid } from "@keraia/kernel/core";
import { type DocumentView, type LineReport, labelClaims, measuringProbes, retractClaim, reviseClaim, writeSection } from "@keraia/kernel/document";
import type { FauxTurn } from "@keraia/providers";
import type { EventData, EventType, Handle, LedgerEvent, NewEvent, RoleBinding, Ulid } from "@keraia/schema";
import { createModelCalls } from "../../../host/src/calls/index.ts";
import { activeView } from "../../../host/src/verify/facts.ts";
import { Desk, KERNEL, MODEL } from "../../../kernel/test/document/support/desk.ts";
import type { Parts } from "../../src/app.ts";
import { createAudit } from "../../src/audit/index.ts";
import { LIMITS } from "../../src/limits.ts";
import { createOutside } from "../../src/outside/index.ts";
import type { CheckerPort, Core, State } from "../../src/ports/index.ts";
import { createStart } from "../../src/start/index.ts";
import { buryOwner } from "../sessions/copies.ts";
import { type ScriptedModels, scriptedModels } from "../support/models.ts";
import { type TestSeams, testSeams } from "../support/seams.ts";
import { type TestServer, startTestServer } from "../support/server.ts";
import { within } from "../support/wait.ts";

/** For tests that start many servers. The machine may be busy. */
export const LONG = { timeout: 120_000 };

// ---- the document

/** The first sentence of a paragraph, for a quotation. */
export const sentence = (n: number): string => `In the setting numbered S${n} the retriever R${n} improves recall by ${n + 20}% over the baseline on ${n + 500} questions from the public test set of that year.`;
export const paragraph = (n: number): string =>
  `${sentence(n)} ` +
  "The authors describe the hardware, the training data and the seeds of all runs in the appendix, and they repeat each run three times with other seeds.";
export const statementFor = (n: number): string => `The retriever R${n} improves recall by ${n + 20}% over the baseline`;

const binding = (model: string, family: string): Extract<RoleBinding, { method: "llm" }> => ({ method: "llm", provider: "faux", model, family, endpoint: "local" });
export const GENERATOR = binding("gen-1", "faux/a");
export const CHECKER = binding("check-1", "faux/c");
export const AUDITOR = binding("judge-1", "faux/b");
/** Configured like the auditor, and used only by a session that names it. */
export const OTHER = binding("judge-2", "faux/d");
export const NONE: RoleBinding = { method: "none" };

export interface Roles { checker?: RoleBinding; auditor?: RoleBinding; prompt?: string; checkerPrompt?: string }

export interface Written { id: Ulid; handle: Handle; statement: string }
export interface Review { root: string; claims: Written[]; evidence: Handle[]; session: Ulid }
export interface ReviewOptions extends Roles {
  claims?: number;
  /** Lines of the section in place of the numbered statements, made from the handles of the passages. */
  lines?: (evidence: readonly Handle[]) => string[];
  policy?: Record<string, Record<string, unknown>>;
  submitted?: boolean;
  /** Of the document. */
  title?: string;
  /** Anything else before the server starts. */
  more?: (desk: Desk) => void;
}

/** Goes on with the document in a new session, with these verifiers. */
export function newSession(desk: Desk, { checker = NONE, auditor = AUDITOR, prompt = VERIFIER_PROMPT, checkerPrompt = VERIFIER_PROMPT }: Roles = {}): void {
  const [session, before] = [desk.id(), desk.session];
  const text = (words: string) => desk.blobs.put(words, { class: "public" });
  desk.record({
    type: "session.started", actor: KERNEL, session,
    data: {
      document: "review", continues: { session: before, seq: desk.ledger.head.seq }, config: desk.project.configHash, policy: desk.project.policyHash,
      prompts: { checker: text(checkerPrompt), auditor: text(prompt) }, tools: { names: [], schemas: text("[]") }, plugins: [],
      roles: { generator: GENERATOR, extractor: GENERATOR, checker, auditor }, algorithms: {}, sandbox: { active: true, kind: "bwrap", version: "1" },
    },
  });
  desk.session = session;
}

export const submission = (session: Ulid, ir: EventData<"document.submitted">["ir"]): NewEvent => ({ type: "document.submitted", actor: MODEL, session, data: { document: "review", branch: session, ir } });

/** A project whose document rests on one paper for every four paraphrases, one passage each. */
export function newReview({ claims = 3, lines, policy, submitted = false, title, more, ...roles }: ReviewOptions = {}): Review {
  const desk = new Desk({ ...(policy && { policy }), ...(title !== undefined && { title }) });
  newSession(desk, roles);
  const count = Math.max(claims, 2);
  const evidence = Array.from({ length: Math.ceil(count / 4) }, (_, paper) => desk.paper({
    id: `doi:10.1000/p${paper}`, section: "results", csl: { type: "article-journal", title: `Paper number ${paper}`, author: [{ family: "Doe", given: "Jane" }], issued: { "date-parts": [[2020]] } },
    text: Array.from({ length: Math.min(4, count - 4 * paper) }, (_, n) => paragraph(4 * paper + n)).join("\n\n"),
  })).flat();
  const body = lines?.(evidence) ?? Array.from({ length: claims }, (_, n) => `${statementFor(n)} [[${evidence[n]!}]].`);
  const report = desk.write(body.join("\n"));
  const written = report.lines.slice(-body.length).map(({ claim, handle, problems }) => {
    assert.ok(claim, JSON.stringify(problems));
    return { id: claim.claim, handle: handle! };
  });
  more?.(desk);
  if (submitted) desk.record(submission(desk.session, desk.blobs.putJson({}, { class: "public" })));
  const statements = written.map(({ handle }) => plain(desk.view.claim(handle)!.current.content.cm));
  const { root } = desk.project.paths;
  desk.project.close();
  return { root, claims: written.map((claim, n) => ({ ...claim, statement: statements[n]! })), evidence, session: desk.session };
}
/** The sentence without its marks. */
const plain = (cm: string): string => cm.replaceAll(/\s*\[\[.*?\]\]/g, "");

const model = (name: string, family: string) => ({ provider: "faux" as const, model: name, family });
const MODELS = { check: model("check-1", "faux/c"), judge: model("judge-1", "faux/b"), other: model("judge-2", "faux/d") };

/** The start as it is, with models in the settings. In keraia.toml they would need the consent of a person for this machine. */
const withModels: typeof createStart = (deps) => {
  const start = createStart(deps);
  return {
    ...start,
    inspect(folder) {
      const site = start.inspect(folder);
      return { ...site, config: { ...site.config, models: MODELS, roles: { ...site.config.roles, checker: "check", auditor: "judge" } } };
    },
  };
};

// ---- the models

export interface Seen {
  statement: string;
  passages: string[];
  /** Everything the model was sent, as text. */
  whole: string;
  /** How many questions this model had before. */
  before: number;
}
export type Say = (question: Seen) => FauxTurn;

export const answer = (value: object, turn: Partial<FauxTurn> = {}): FauxTurn => ({ steps: [{ text: JSON.stringify(value) }], ...turn });
/** Words that a verifier could point to. */
const anchorIn = (passage: string): string => passage.split(" ").slice(0, 9).join(" ");
export const supported = ({ passages }: Pick<Seen, "passages">, turn?: Partial<FauxTurn>): FauxTurn => answer({ anchor: anchorIn(passages[0]!), strength: "same", issue: "none", verdict: "supported" }, turn);
export const rejected = (turn?: Partial<FauxTurn>, issue = "number"): FauxTurn => answer({ anchor: "", strength: "stronger", issue, verdict: "not_supported" }, turn);
export const undecided = (): FauxTurn => answer({ anchor: "", strength: "same", issue: "none", verdict: "cannot_determine" });

/** A numbered statement next to its own passage: a claim of the document, and never a probe. */
export const isTrue = ({ statement, passages }: Seen): boolean => {
  const n = /R(\d+)/.exec(statement)?.[1];
  return n !== undefined && statement.startsWith(statementFor(Number(n))) && passages.some((text) => text.startsWith(paragraph(Number(n)).slice(0, 60)));
};
/** A claim next to another passage: a probe for sure, and never the opposite of a claim that has passed. */
export const isMoved = (question: Seen): boolean => question.statement.startsWith(statementFor(Number(/R(\d+)/.exec(question.statement)?.[1]))) && !isTrue(question);
/** An honest question beside the probes: a sentence of the passage, word for word. */
export const isControl = ({ statement, passages }: Seen): boolean => passages.some((text) => text.includes(statement));
/** Finds every change: it passes what is right and nothing else. */
export const honest: Say = (question) => (isTrue(question) || isControl(question) ? supported(question) : rejected());

/** The probes of an audit that its share is about, by the rule of the kernel. */
export const counted = (server: Pick<AuditServer, "events">, audit = server.events("audit.started")[0]!.data.audit): LedgerEvent<"probe.recorded">[] => {
  const [from, to] = [server.events("audit.started"), server.events("audit.completed")].map((events) => events.find(({ data }) => data.audit === audit)?.seq);
  return measuringProbes(server.events("probe.recorded").filter(({ data }) => data.audit === audit), server.events("check.recorded").filter(({ seq }) => seq > from! && seq < (to ?? Infinity)));
};

export function readQuestion(whole: string, before = 0): Seen {
  const parts = (name: string) => [...whole.matchAll(new RegExp(`<${name} ([0-9a-f]{16})>\\n([\\s\\S]*?)\\n</${name} \\1>`, "g"))].map(([, , text]) => text!);
  return { statement: parts("claim")[0]!, passages: parts("text"), whole, before };
}

export interface Models extends ScriptedModels {
  /** What a model was asked, in order. */
  asked(name: string): Seen[];
}

const textOf = (request: unknown): string => {
  const { messages } = request as { messages: { content?: unknown; text?: string }[] };
  return messages.map((message) => message.text ?? (typeof message.content === "string" ? message.content : JSON.stringify(message.content))).join("\n");
};

/** `gate`: every question waits here before its answer. */
export function verifiers(say: { check?: Say; judge?: Say; other?: Say; gate?: (name: string, question: Seen) => Promise<void> | void } = {}): Models {
  const counts = new Map<string, number>();
  const script = (name: string, model: string, family: string, how: Say) => ({
    script: Array.from({ length: 2_000 }, () => (request: unknown) => {
      const before = counts.get(name) ?? 0;
      counts.set(name, before + 1);
      return how(readQuestion(textOf(request), before));
    }), options: { model, family },
  });
  const models = scriptedModels({ check: script("check", "check-1", "faux/c", say.check ?? honest), judge: script("judge", "judge-1", "faux/b", say.judge ?? honest), other: script("other", "judge-2", "faux/d", say.other ?? honest) });
  const open: Models["open"] = (name) => {
    const provider = models.open(name);
    return {
      ...provider,
      async *stream(request, signal) {
        await say.gate?.(name, readQuestion(textOf(request)));
        yield* provider.stream(request, signal);
      },
    };
  };
  return { ...models, open, asked: (name) => models.requests(name).map((request, n) => readQuestion(textOf(request), n)) };
}

// ---- the server

export interface AuditServer extends TestServer {
  readonly core: Core;
  readonly models: Models;
  /** Events of a type, in the order of the ledger. */
  events<T extends EventType>(type: T): LedgerEvent<T>[];
  /** Resolves when the ledger holds at least `count` events of a type that `fits`. */
  until<T extends EventType>(type: T, count?: number, fits?: (event: LedgerEvent<T>) => boolean): Promise<LedgerEvent<T>[]>;
  view<T>(read: (view: DocumentView) => T): T;
  /** Label with class, reason and what is missing. */
  label(claim: Pick<Written, "id">): string;
  labels(): Record<string, string>;
  record(...events: NewEvent[]): Promise<void>;
  /** The agent writes these lines at the end of the section, or at another place. */
  write(lines: readonly string[], section?: string): Promise<LineReport[]>;
  revise(claim: Pick<Written, "handle">, line: string): Promise<void>;
  retract(claim: Pick<Written, "handle">): Promise<void>;
  /** The session goes on with other verifiers. */
  begin(roles: Roles): Promise<void>;
  /** Lets the time of the server pass until something is there. */
  pass<T>(work: Promise<T>, step?: number): Promise<T>;
  /** The agent hands in what is there. */
  submit(): Promise<void>;
  audit(): Promise<{ changed: boolean; job: { job: string; state: string } }>;
}

export interface ServeOptions {
  /** Runs before MODEL stores a blob: a request before it is sent, or the bytes of an answer after the last of them came. */
  storing?: (content: string) => void;
  /** Calls that MODEL has been given and has not ended, after each new one. Its own gate may hold some of them back. */
  calling?: (open: number) => void;
  models?: Models; checker?: CheckerPort; modules?: Partial<Parts["modules"]>; limits?: Partial<typeof LIMITS>;
  /** Anything else in place of the real one. */
  outside?: (around: Parameters<typeof createOutside>[0]) => Partial<ReturnType<typeof createOutside>>;
  createOutputs?: Parts["createOutputs"];
  seams?: TestSeams;
}

/** Starts on a copy must not make the IDs of the server whose folder was copied. */
let starts = 0;

export async function serve({ root }: Pick<Review, "root">, { models = verifiers(), checker, modules = {}, limits, storing, calling, outside = () => ({}), createOutputs, seams = testSeams(`audit ${starts++}`) }: ServeOptions = {}): Promise<AuditServer> {
  let core!: Core;
  const none = () => ({});
  const server = await startTestServer({
    root, seams, ...(limits && { limits }),
    parts: {
      createStart: withModels, ...(createOutputs && { createOutputs }),
      outside: (around) => ({ ...createOutside(around), models, ...(checker && { checker }), ...outside(around) }),
      createCalls(ports) {
        const calls = createModelCalls({ ...ports, blobs: { read: (blob) => ports.blobs.read(blob), store(content, label) { storing?.(String(content)); return ports.blobs.store(content, label); } } }, LIMITS);
        let open = 0;
        return {
          ...calls,
          async call(call) {
            calling?.(open += 1);
            try {
              return await calls.call(call);
            } finally {
              open -= 1;
            }
          },
        };
      },
      modules: {
        read: none, http: none, sources: none, workspace: none, settings: none, build: none, release: none, bundle: none, sessions: none, review: none, ...modules,
        audit: (given) => createAudit(core = given),
      },
    },
  });
  return { ...server, ...tools(server, core), core, models };
}

const sessionIn = (state: State): Ulid => activeView(state, "review")!.session;

function tools(server: TestServer, core: Core): Omit<AuditServer, keyof TestServer | "core" | "models"> {
  const { history, writer } = server.records;
  const all = () => history.after(-1, Number.POSITIVE_INFINITY);
  const events = <T extends EventType>(type: T) => all().filter((event) => event.type === type) as unknown as LedgerEvent<T>[];
  const view = <T>(read: (view: DocumentView) => T): T => core.journal.read((state) => read(activeView(state, "review")!));
  const labels = () => view((now) => Object.fromEntries([...labelClaims(now).values()].map(({ claim, result }) => [claim.id, [result.label, result.by, result.reason, ...(result.missing ?? [])].filter(Boolean).join(" ")])));
  const record = async (...added: NewEvent[]) => { await core.journal.record((tx) => { tx.append(...added); }); };
  return {
    events, view, labels, record, label: ({ id }) => labels()[id]!,
    until: <T extends EventType>(type: T, count = 1, fits: (event: LedgerEvent<T>) => boolean = () => true) => within(new Promise<LedgerEvent<T>[]>((resolve) => {
      const look = () => {
        const found = events(type).filter(fits);
        if (found.length >= count) resolve(found);
        return found.length >= count;
      };
      if (!look()) writer.onDurable(() => { look(); });
    }), () => `there were not ${count} of ${type}; ledger: ${all().map((event) => event.type).join(" ")}; log: ${JSON.stringify(server.seams.log.entries)}`),
    async write(lines, section = "results") {
      const { value } = await core.journal.record((tx) => writeSection(tx.kernel, { session: sessionIn(tx), actor: MODEL, section, title: "Results", body: lines.join("\n"), mode: "append" }));
      return value.lines;
    },
    async revise({ handle }, line) {
      const { value } = await core.journal.record((tx) => reviseClaim(tx.kernel, { session: sessionIn(tx), actor: MODEL, claim: handle, body: line }));
      assert.ok(value.recorded, JSON.stringify(value.lines));
    },
    async retract({ handle }) { await core.journal.record((tx) => retractClaim(tx.kernel, { session: sessionIn(tx), actor: MODEL, claim: handle })); },
    async begin({ checker = NONE, auditor = AUDITOR, prompt = VERIFIER_PROMPT, checkerPrompt = VERIFIER_PROMPT }) {
      const text = (words: string) => core.blobs.store(words, { class: "public" });
      const [prompts, schemas] = [{ checker: await text(checkerPrompt), auditor: await text(prompt) }, await text("[]")];
      await core.journal.record((tx) => {
        const before = sessionIn(tx);
        const { data } = events("session.started").findLast(({ session }) => session === before)!;
        tx.append({ type: "session.started", actor: KERNEL, session: newUlid(tx.kernel.runtime), data: { ...data, continues: { session: before, seq: tx.head.seq }, prompts, tools: { names: [], schemas }, roles: { ...data.roles, checker, auditor } } });
      });
    },
    async pass(work, step = 1_000) {
      let over = false;
      const done = work.finally(() => { over = true; });
      done.catch(() => {});
      while (!over) {
        await new Promise((resolve) => { setTimeout(resolve, 2); });
        if (!over) server.seams.clock.advance(step);
      }
      return done;
    },
    async submit() {
      const ir = await core.blobs.store("{}", { class: "public" });
      await record(submission(core.journal.read(sessionIn), ir));
    },
    audit: async () => (await server.client.call("startAudit", { params: { document: "review" }, body: {} } as never)).ok() as never,
  };
}

/** Copies the project in the moment in which something was recorded, as a power cut would leave it. */
export function copyWhen(server: Pick<AuditServer, "root" | "records">, when: (events: readonly LedgerEvent[]) => boolean): string[] {
  const copies: string[] = [];
  server.records.writer.onDurable(({ events }) => { if (when(events)) copies.push(copyOf(server.root)); });
  return copies;
}
export function copyOf(root: string): string {
  const folder = mkdtempSync(join(tmpdir(), "krc-"));
  after(() => { rmSync(folder, { recursive: true, force: true }); });
  cpSync(root, folder, { recursive: true, filter: (path) => !/\.sock$/.test(path) });
  buryOwner(folder);
  return folder;
}

// ---- looking at results

export const verdictsOf = (events: readonly LedgerEvent<"check.recorded">[], code: "M-SUPPORT-AUDIT" | "M-SUPPORT-CHECK" = "M-SUPPORT-AUDIT") =>
  events.filter(({ data }) => data.code === code).map(({ data }) => [("claim" in data.target ? data.target.claim : ""), data.verdict, ..."reason" in data ? [data.reason] : []].join(" "));

export { KERNEL, MODEL };
