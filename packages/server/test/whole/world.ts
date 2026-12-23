// SPDX-License-Identifier: AGPL-3.0-only

// All modules as they are shipped, in a small world: one paper behind the real network of the kernel, models with a
// script, a shell whose commands are functions. The generator, the checker and the person decide from what they see what is
// left to do, so a run that was cut off anywhere goes on from there and can be compared with one that was not.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { activeHead, openCalls, sessionsState } from "@keraia/host";
import { DocumentView, documentState, readFrom } from "@keraia/kernel/document";
import { BlobStore } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import type { FauxScript, FauxTurn } from "@keraia/providers";
import type { LedgerEvent, ProjectConfig, Ulid } from "@keraia/schema";
import { FakeRegistries } from "../../../kernel/test/support/registry.ts";
import { createOutside } from "../../src/outside/index.ts";
import { createServerNet } from "../../src/outside/net.ts";
import { answer, readQuestion } from "../audit/support.ts";
import { type FakeExtractor, type FakeNet, type Site, fakeExtractor, fakeNet, openCopies, paper, pdf, registries } from "../sources/support.ts";
import { type ScriptedModels, scriptedModels } from "../support/models.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { type TestSeams, testSeams } from "../support/seams.ts";
import { type Script, type ScriptedShell, scriptedShell } from "../workspace/scripted.ts";
import { type Request, type Scene, type SceneOptions, STATEMENT, calls, planned, said, scene, standing, text, wrote } from "../sessions/support.ts";

// ---- the paper

export const DOI = "10.1000/dense";
export const COPY = "https://repo.example.org/dense.pdf";
const WORK = { title: "Dense retrieval for open questions", authors: ["Ada Doe"], year: 2020, venue: "Journal of Tests", doi: DOI, openalex: { published: true } };
const finding = (n: number): string => `Finding ${n} says that the retriever improves recall by ${n}% on the public questions of that year, which is more than the baseline had reached.`;
/** Two pages, so that the extractor is asked. */
export const TEXT = paper(WORK.title, ...Array.from({ length: 200 }, (_, i) => finding(i)));
export const theSite: Site = registries(new FakeRegistries(WORK), (url) => (url.includes("select=") && url.includes("openalex") ? openCopies(DOI, COPY) : url === COPY ? pdf(TEXT) : undefined));

// ---- who acts

export const NOTES = "The retriever helps.\n";
export const REVISED = "We compare only published systems, each of them once.";
/** What the command `count` leaves in `work/`. */
export const COUNTED = "12 papers\n";
const SCRIPTS: Readonly<Record<string, Script>> = {
  count: async ({ file, out }) => { const { writeFileSync } = await import("node:fs"); writeFileSync(file("count.txt"), COUNTED); out("counted 12\n"); },
};

/** Handle and number of the first finding that a request shows. */
function evidenceIn(shown: string): { handle: string; n: string } | undefined {
  const [, handle, n] = /^(e:[0-9a-z]{5})[^\n]*\n(?: {2}gist:[^\n]*\n)? {2}\| Finding (\d+) says/m.exec(shown) ?? [];
  return handle !== undefined && n !== undefined ? { handle, n } : undefined;
}
export const claimOf = ({ handle, n }: { handle: string; n: string }): string => `The retriever improves recall by ${n}% on public questions [[${handle} "improves recall by ${n}% on the public questions"]].`;

/** Finds out from each request what is left to do, whatever has happened before: also from the summary that begins an epoch, which repeats no passage. */
export function writer(request: Request): FauxTurn {
  const all = said(request).join("\n");
  const has = (words: RegExp) => words.test(all);
  if (request.toolChoice === "none") return text("I stopped here.");
  if (request.system.includes("No plan is confirmed yet")) return calls(planned());
  // What a person has sent back stands in the last message, be it theirs, the kernel's or the summary.
  // The present text of what a person has written themselves is only said: nobody asks for another one.
  const open = [...said(request).at(-1)!.replaceAll(/^A person has changed the document\. Present text:\n(?:- c:.*\n?)*/gm, "").matchAll(/^(?:- |revise )(c:[0-9a-z]{5})(?:: | \(requested)/gm)].map(([, claim]) => claim!);
  if (open.length > 0) return calls(...open.map((claim): Parameters<typeof calls>[number] => ["revise", { claim, action: "replace", body: REVISED }]));
  if (all.lastIndexOf("The document is submitted") > all.lastIndexOf(" is recorded.")) return text("The document is done.");
  if (has(/Section results is recorded|## results\n- c:/)) return calls(["submit", {}]);
  const evidence = evidenceIn(all);
  if (!evidence) {
    const work = /^(?:- )?(s:[0-9a-z]{5}) (?!web page|https?:)/m.exec(all)?.[1];
    if (work === undefined) return calls(["search", { query: "dense retrieval" }]);
    return calls(["read", { source: work }], ["find", { query: "recall" }]);
  }
  if (!has(/"work\/notes\.md"/)) return calls(["ws_write", { path: "notes.md", content: NOTES }], ["shell", { command: "count" }]);
  if (!has(/counted 12/)) return calls(["shell", { command: "count" }]);
  return calls(wrote(`${claimOf(evidence)}\n${STATEMENT}`));
}

const promptIn = ({ messages }: Pick<Request, "messages">): string => messages.map((message) => ("text" in message ? message.text : "")).join("\n");
/** Chooses the fifth passage it is shown that is a finding. */
export function extracts(request: Request): FauxTurn {
  const shown = [...promptIn(request).matchAll(/^\[(\d+)\]\n {2}\| Finding/gm)].map(([, passage]) => Number(passage));
  return answer({ cards: shown.length > 4 ? [{ passage: shown[4], gist: "Recall rises." }] : [] });
}
/** Finds every statement about a finding supported that names its number. */
export function judges(request: Request): FauxTurn {
  const { statement, passages } = readQuestion(promptIn(request));
  const n = /recall by (\d+)%/.exec(statement)?.[1];
  const isTrue = n !== undefined && passages.some((passage) => passage.includes(`by ${n}%`));
  return answer(isTrue ? { anchor: `improves recall by ${n}% on the public questions`, strength: "same", issue: "none", verdict: "supported" } : { anchor: "", strength: "stronger", issue: "number", verdict: "not_supported" });
}

// ---- the server

const CAPABLE = { tools: true, structured_output: "json_schema", context_window: 200_000, max_output: 8_000 } as const;
const often = (turn: (request: Request) => FauxTurn): FauxScript => Array.from({ length: 400 }, () => turn as FauxScript[number]);
const SAME = (config: ProjectConfig): ProjectConfig => config;

export interface WorldOptions extends Pick<SceneOptions, "root" | "limits" | "policy" | "audit" | "window" | "parts" | "checks"> {
  script?: (request: Request) => FauxTurn;
  site?: Site;
  net?: FakeNet;
  extractor?: FakeExtractor;
  /** Of the models `extract` and `second`, both of which can choose passages. */
  extracting?: (request: Request) => FauxTurn;
  scripts?: Readonly<Record<string, Script>>;
  settings?: (config: ProjectConfig) => ProjectConfig;
  seams?: TestSeams;
  /** Called whenever a named step is passed, with how often it was passed before. */
  watch?: (step: string, before: number) => Promise<void> | void;
}
export interface World extends Scene {
  readonly net: FakeNet;
  readonly extractor: FakeExtractor;
  readonly shell: ScriptedShell;
  /** How often each model was asked. */
  asked(): Record<string, number>;
  /** The person does what is to be done until the document is handed over. */
  finish(): Promise<void>;
}

/** No name of the ledger is made twice, also not by a server on a copy of a folder. */
let starts = 0;

export async function world({ root = newProject(), script = writer, site = theSite, net = fakeNet(site), extractor = fakeExtractor(), extracting = extracts, checks = often(judges), scripts = {}, settings = SAME, seams = testSeams(`world ${starts += 1}`), watch, parts, ...options }: WorldOptions = {}): Promise<World> {
  // A copy goes on after the last event, whose time must not lie in the future.
  if (existsSync(join(projectPaths(root).ledger, "events.jsonl"))) seams.clock.jump(Math.max(0, Date.parse(ledgerOf(root).at(-1)?.ts ?? "") + 1_000 - seams.clock.now() || 0));
  if (watch) watched(seams, watch);
  const others = scriptedModels(Object.fromEntries(["extract", "second"].map((name) => [name, { script: often(extracting), options: { model: `${name}-1`, family: `faux/${name}`, capabilities: CAPABLE } }])));
  let models!: ScriptedModels;
  const wrap = (given: ScriptedModels): ScriptedModels => {
    const of = (name: string) => (name === "extract" || name === "second" ? others : given);
    return models = { ...given, open: (name) => of(name).open(name), requests: (name) => of(name).requests(name), hold: (name) => of(name).hold(name) };
  };
  const shell = scriptedShell(root, { ...SCRIPTS, ...scripts });
  const entry = (name: string): ProjectConfig["models"][string] => ({ provider: "openai-chat", model: `${name}-1`, base_url: "http://127.0.0.1:9/v1", capabilities: CAPABLE });
  const run = await scene({
    ...options, root, seams, script, checks, wrap, isWhole: true, checker: true,
    settings: (config) => settings({ ...config, models: { ...config.models, extract: entry("extract"), second: entry("second") }, roles: { ...config.roles, extractor: "extract" } }),
    parts: {
      outside: (around) => ({ ...createOutside(around), models, net: createServerNet(around, { resolve: async () => ["93.184.215.14"], transport: net.transport }), extractor, shell }),
      ...parts,
    },
  });
  // Registries are asked at most so many times a second. Time that nobody needs does no harm: it is a few minutes for a whole run.
  const passing = setInterval(() => { seams.clock.advance(20); }, 1);
  const stop = async () => {
    await run.stop();
    clearInterval(passing);
  };
  const made: World = {
    ...run, stop, net, extractor, shell,
    asked: () => Object.fromEntries(["gen", "other", "check", "extract", "second"].map((name) => [name, models.requests(name).length])),
    finish: () => actUntilDone(made),
  };
  return made;
}

/** Every step is still for the test to hold or to let fail; `watch` comes after that. */
function watched({ steps }: TestSeams, watch: NonNullable<WorldOptions["watch"]>): void {
  const counts = new Map<string, number>();
  const count = (step: string): number => {
    const before = counts.get(step) ?? 0;
    counts.set(step, before + 1);
    return before;
  };
  const [pass, reach] = [steps.pass.bind(steps), steps.reach.bind(steps)];
  steps.pass = (step) => {
    pass(step);
    void watch(step, count(step));
  };
  steps.reach = async (step) => {
    await reach(step);
    await watch(step, count(step));
  };
}

// ---- the person

export const WORDS = ["Write about retrieval.", "Keep it short."] as const;
export const GO_ON = "Go on.";

/** What somebody else has done in the meantime. The person looks again. */
const OVERTAKEN = /"code":"(?:session_active|session_busy|session_ended|plan_superseded|plan_already_confirmed|already_answered|not_found)"/;
/** Does what is to be done now, by what the ledger says, until the document is handed over and nothing runs. */
export async function actUntilDone(run: World, { document = "review", patience = 20_000 }: { document?: string; patience?: number } = {}): Promise<void> {
  const { client } = run;
  const done = (answer: { ok(): unknown }): void => {
    try { answer.ok(); } catch (error) { if (!OVERTAKEN.test(String(error))) throw error; }
  };
  for (let left = patience; left > 0; left -= 1) {
    const session = headOf(run, document);
    if (session === undefined) {
      done(await client.call("createSession", { body: { document } }));
      continue;
    }
    const lineage = lineOf(run, session);
    const heard = await Promise.all(run.of("input.received").filter((event) => event.data.origin === "user" && lineage.has(event.session!)).map(({ data }) => run.text(data.text)));
    const isPlanned = run.of("plan.confirmed").some((event) => lineage.has(event.session!));
    const params = { session };
    const say = async (words: string, mode: "queue" | "steer"): Promise<void> => { done(await client.call("sendInput", { params, body: { text: words, mode } })); };
    const { state, reason } = standing(run, session);
    if (!heard.includes(WORDS[0])) await say(WORDS[0], "queue");
    else if (reason === "plan_confirmation") done(await client.call("confirmPlan", { params: { plan: run.of("plan.recorded").findLast((event) => lineage.has(event.session!))!.data.plan }, body: {} }));
    else if (reason === "query_confirmation") {
      const [open] = run.read(() => openCalls(run.record(session)));
      if (open) done(await client.call("decideQuery", { params: { session, invocation: open.id }, body: { send: true } }));
    } else if (reason === "escalation") {
      const escalation = run.record(session).pause?.escalation;
      if (escalation !== undefined) done(await client.call("answerEscalation", { params: { escalation }, body: { text: "As you think best.", option: 0 } }));
    } else if (isPlanned && !heard.includes(WORDS[1])) await say(WORDS[1], "steer");
    else if (reason === "restart" || reason === "user" || reason === "provider_error") done(await client.call("resumeSession", { params }));
    else if (state === "idle" && run.of("document.submitted").some((event) => lineage.has(event.session!))) return;
    else if (state === "running") await new Promise((resolve) => { setTimeout(resolve, 1); });
    // A session that goes on from another one waits until somebody says something.
    else if (state === "idle" && heard.filter((words) => words === GO_ON).length < 10) await say(GO_ON, "queue");
    else assert.fail(`nobody knows what to do about a session that is ${state} ${reason ?? ""}: ${run.types().slice(-40).join(" ")}; log: ${JSON.stringify(run.seams.log.entries)}`);
  }
  assert.fail(`the work does not come to an end: ${run.types().slice(-40).join(" ")}; log: ${JSON.stringify(run.seams.log.entries)}`);
}
/** The session that writes on the active branch, if there is one. */
export const headOf = (run: Scene, document = "review"): Ulid | undefined => run.read((state) => activeHead(state.of(sessionsState), document)?.id);
/** The session and those it goes on from. */
export function lineOf(run: Scene, session: Ulid): Set<Ulid> {
  const line = new Set<Ulid>();
  for (let id: Ulid | undefined = session; id !== undefined; id = run.record(id).parent?.session) line.add(id);
  return line;
}

// ---- what came of it

/** The text of the document without the names that every run makes anew, and with what stands behind each sentence. */
export function documentOf(run: Pick<Scene, "read" | "of" | "root">, session: Ulid = run.of("document.submitted").at(-1)!.session!): string[] {
  return run.read((state) => {
    const view = new DocumentView(state.of(documentState), session, readFrom(new BlobStore(projectPaths(run.root).blobs)));
    return [...view.claims.values()].filter((claim) => claim.state === "active").map(({ section, slot, current }) => `${section}/${slot}: ${current.content.cm.replace(/e:[0-9a-z]{5}/g, "e:?").replace(/by \d+%/g, "by ?%")}`);
  });
}
/** Files in `work/` that somebody made there. */
export const workOf = (root: string): Record<string, string> => Object.fromEntries(readdirSync(join(root, "work"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort().map((path) => [path.slice(join(root, "work").length + 1), readFileSync(path, "utf8")]));
/** What was recorded of each source, once each. */
export const sourcesOf = (events: readonly LedgerEvent[]): string[] => events.flatMap((event) => (event.type === "source.registered" ? [event.data.source] : event.type === "snapshot.stored" ? [`${event.data.source} ${event.data.content.sha256} ${event.data.access}`] : [])).sort();
