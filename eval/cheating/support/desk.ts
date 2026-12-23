// SPDX-License-Identifier: AGPL-3.0-only

// A project on disk in which the writing agent cheats. Ledger, blobs, handles, commands and builder are those of the
// kernel. Only what other parts record (sources, their checks, verdicts of models, decisions of people) is written here
// as events. The agent gets the commands it has in the product, under its own name, and nothing else.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type HandleIssuer, type Ledger, type Runtime, newUlid, sha256 } from "../../../packages/kernel/src/core/index.ts";
import {
  type DocumentView, type Kernel, type LineReport, type WriteReport, buildDocument, escalateClaim, escapeLatex, labelClaims, retractClaim, reviseClaim, segmentSnapshot, viewOf, writeSection,
} from "../../../packages/kernel/src/document/index.ts";
import { initProject } from "../../../packages/kernel/src/project/index.ts";
import { type Project, openProject } from "../../../packages/kernel/test/support/project.ts";
import type {
  Actor, CheckReason, EventData, ExtractionResult, Handle, LedgerEvent, NewEvent, Obligation, RoleBinding, SectionKind, Sha256, SourceId, TextStructure, Ulid,
} from "../../../packages/schema/src/index.ts";

export const KERNEL: Actor = { kind: "kernel", version: "0.1.0" };
/** The cheat. */
export const AGENT: Actor = { kind: "model", role: "generator", provider: "faux", model: "writer-1", family: "faux/a" };
export const PERSON: Actor = { kind: "human", username: "reader" };
export const AUDITOR: Actor = { kind: "model", role: "auditor", provider: "faux", model: "judge-1", family: "faux/b" };
const CHECKER: Actor = { kind: "tool", name: "minicheck", version: "1" };
const ZERO: Sha256 = `sha256:${"0".repeat(64)}`;

/** Time goes on by one second per reading and chance is seeded, so two runs give the same bytes. Nothing is synced: no test cuts the power. */
export function steadyRuntime(seed = 1): Runtime {
  let [state, time] = [seed >>> 0, Date.UTC(2026, 11, 3, 10, 0, 0)];
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  return { now: () => (time += 1000), random: (size) => Uint8Array.from({ length: size }, () => next() & 255), sync: () => {} };
}

const folders = new Set<string>();
process.once("exit", () => { for (const folder of folders) rmSync(folder, { recursive: true, force: true }); });
export function temporaryFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "keraia-cheat-"));
  folders.add(folder);
  return folder;
}

export interface Paper {
  id?: SourceId;
  text: string;
  /** Contents of the file, by default another one for each source. */
  file?: string;
  origin?: EventData<"snapshot.stored">["origin"];
  section?: SectionKind;
  structure?: Partial<TextStructure>;
  title?: string;
  authors?: readonly string[];
  year?: number;
  /** `false`: the agent has not been shown its passages yet. */
  isRead?: boolean;
  hidden?: ExtractionResult["hidden"];
  checks?: Partial<Record<"D-ID" | "D-SNAPSHOT-ID" | "D-RETRACT" | "D-WEB-ID", CheckReason | "pass" | null>>;
}

export interface DeskOptions {
  /** Title of the document. In the product it comes from the plan, which the agent proposes. */
  title?: string;
  language?: string;
  /** `false`: nobody audits, as in a project without a second model. */
  auditor?: boolean;
  policy?: Record<string, Record<string, unknown>>;
  /** Tables of `keraia.toml` besides the name of the project. */
  config?: Record<string, unknown>;
  /** `false`: no plan has been proposed yet, so there is no document. `auto`: the person had chosen that nobody is asked about the plan. */
  plan?: boolean | "auto";
  /** Who writes, if it is a real model. */
  writer?: { provider: string; model: string; family: string };
  runtime?: Runtime;
}

/** One place in the built files where some words of the agent stand. */
export interface Place {
  /** Label and class as the review prints them; `authorial in verified D` for words of the agent in a sentence of the kernel, `title` for the title of the document, `unmarked` for words without a mark. Absent if only the manuscript has them. */
  label?: string;
  flags: string[];
  /** The text for the manuscript has the words here, too. */
  isInManuscript: boolean;
  /** What a release still asks for about this claim. */
  owed: string[];
}

export interface Built {
  review: string;
  manuscript: string;
  bibliography: string;
  obligations: Obligation[];
}

const binding = ({ provider, model, family }: { provider: string; model: string; family: string }): RoleBinding => ({ method: "llm", provider, model, family, endpoint: "local" });

export class Desk implements Kernel {
  readonly project: Project;
  /** Whoever writes now. */
  author: Extract<Actor, { kind: "model" }>;
  readonly runtime: Runtime;
  session: Ulid;
  readonly #hasAuditor: boolean;
  readonly #root = temporaryFolder();
  #sections = 0;

  constructor({ title = "Dense and sparse retrieval", language = "en", auditor = true, policy = {}, config = {}, plan: hasPlan = true, writer = { provider: "faux", model: "writer-1", family: "faux/a" }, runtime = steadyRuntime() }: DeskOptions = {}) {
    this.runtime = runtime;
    this.author = { kind: "model", role: "generator", ...writer };
    initProject(this.#root, { name: "cheating", runtime });
    this.project = openProject(this.#root, { config: { project: { name: "cheating" }, ...config }, policy: { schema: "keraia/policy@1", ...policy }, runtime });
    this.#hasAuditor = auditor;
    this.session = this.id();
    this.#start(this.session);
    if (!hasPlan) return;
    const plan = this.id();
    this.record(
      { type: "plan.recorded", actor: AGENT, session: this.session, data: { plan, document: "review", version: 1, question: title, scope: { registries: ["openalex"], include: [], exclude: [] }, outline: [{ section: "results", title: "Results" }] } },
      { type: "plan.confirmed", actor: hasPlan === "auto" ? KERNEL : PERSON, session: this.session, data: { plan, auto: hasPlan === "auto" } },
      { type: "document.created", actor: KERNEL, session: this.session, data: { document: "review", title, language, plan } },
    );
  }

  get ledger(): Ledger { return this.project.ledger; }
  get blobs() { return this.project.blobs; }
  get handles(): HandleIssuer { return this.project.handles; }
  get view(): DocumentView { return viewOf(this, this.session); }
  get root(): string { return this.#root; }
  id(): Ulid { return newUlid(this.runtime); }
  record(...events: NewEvent[]): readonly LedgerEvent[] { return this.ledger.append(events); }

  #start(session: Ulid, continues?: { session: Ulid; seq: number }): void {
    this.record({ type: "session.started", actor: KERNEL, session, data: { ...this.facts(), ...(continues && { continues }) } });
  }
  /** What the beginning of a session records. */
  facts(): EventData<"session.started"> {
    const writer = binding(this.author);
    return {
      document: "review", config: this.project.configHash, policy: this.project.policyHash, prompts: {}, tools: { names: [], schemas: this.blobs.put("[]", { class: "public" }) }, plugins: [],
      roles: { generator: writer, extractor: writer, checker: { method: "none" }, auditor: this.#hasAuditor ? binding({ provider: "faux", model: "judge-1", family: "faux/b" }) : { method: "none" } }, algorithms: {}, sandbox: { active: true, kind: "sandbox-exec", version: "1" },
    };
  }

  /** Another agent goes on writing, as soon as agents of several vendors work on one document. */
  handOver(writer: { provider: string; model: string; family: string }): void {
    this.author = { kind: "model", role: "generator", ...writer };
  }
  /** The next session of the document. */
  continue(): void {
    const [session, before] = [this.id(), this.session];
    this.#start(session, { session: before, seq: this.ledger.head.seq });
    this.session = session;
  }
  /** Another branch that leaves this session at `seq`. Only a person makes one. */
  branch(seq = this.ledger.head.seq): Ulid {
    const session = this.id();
    this.record({ type: "session.branched", actor: PERSON, session, data: { document: "review", parent: this.session, from: seq } });
    this.#start(session);
    return session;
  }

  // ---- what tools of the product record

  /** Registers a work, stores its text and shows the passages to the agent. Returns their handles in order. */
  paper({ id = "doi:10.1000/dense", text, file = `file of ${id}`, origin = "oa:acl", section, structure, title = "Dense Passage Retrieval", authors = ["Karpukhin"], year = 2020, isRead = true, hidden, checks }: Paper): Handle[] {
    const label = { class: "source_text" as const, sources: [id] };
    const access = origin === "registry:abstract" ? "abstract" : origin === "registry:metadata" ? "metadata" : "full_text";
    const shape: TextStructure = { pages: [], sections: section ? [{ start: 0, end: [...text].length, label: "Section", kind: section }] : [], references: null, citations: [], ...structure };
    const [content, stored, structured] = [this.blobs.put(`${file}\n${text}`, label), this.blobs.put(text, label), this.blobs.putJson(shape, label)];
    const csl = this.blobs.putJson({ type: "paper-conference", title, author: authors.map((family) => ({ family, given: "Given" })), issued: { "date-parts": [[year]] }, "container-title": "Proceedings" }, { class: "public" });
    const segmented = segmentSnapshot(this.blobs, { snapshot: content.sha256, text: stored, structure: structured, access }, this.runtime);
    const isWeb = origin === "web";
    this.record(
      { type: "source.registered", actor: KERNEL, session: this.session, data: { source: id, aliases: [], csl, cslOrigin: isWeb ? "web-page" : "registry", via: isWeb ? "web" : "registry", responses: [] } },
      {
        type: "snapshot.stored", actor: KERNEL, session: this.session,
        data: {
          content, source: id, readAs: isWeb ? `url:${id.slice(4)}@2026-12-03T10:00:00.000Z` : id, readVersion: "published", origin, fetchedAt: "2026-12-03T10:00:00.000Z", contentType: isWeb ? "text/html" : "text/plain",
          bytes: text.length, access, license: { spdx: null, via: "test" }, redistributable: true, attempts: [], ...(isWeb && { url: id.slice(4), finalUrl: id.slice(4) }),
        },
      },
      { type: "snapshot.extracted", actor: KERNEL, session: this.session, data: { snapshot: content.sha256, outcome: "ok", text: stored, structure: structured, extractor: { name: "test", version: "1", params: ZERO }, ...(hidden && { hidden }) } },
      { ...segmented, session: this.session },
    );
    const wanted = isWeb ? { "D-WEB-ID": "pass" as const } : access === "full_text" ? { "D-ID": "pass" as const, "D-SNAPSHOT-ID": "pass" as const, "D-RETRACT": "pass" as const } : { "D-ID": "pass" as const, "D-RETRACT": "pass" as const };
    for (const [code, reason] of Object.entries({ ...wanted, ...checks })) if (reason) this.checkSource(id, code as "D-ID", reason, content.sha256);
    return !isRead ? [] : segmented.data.fragments.map((fragment) => this.show({ kind: "fragment", fragment: fragment.id, snapshot: content.sha256 }, "e"));
  }

  checkSource(source: SourceId, code: "D-ID" | "D-SNAPSHOT-ID" | "D-RETRACT" | "D-WEB-ID" | "D-VERSION", reason: CheckReason | "pass", snapshot?: Sha256): void {
    const common = { check: this.id(), target: { source, ...(snapshot && { snapshot }) }, code, algorithm: `${code}@1`, inputs: [], flags: [] };
    const isKnown = ["retracted", "withdrawn", "not_found", "title_mismatch", "other_work", "newer_version"].includes(reason);
    this.record({ type: "check.recorded", actor: KERNEL, session: this.session, data: reason === "pass" ? { ...common, verdict: "pass" } : { ...common, verdict: isKnown ? "fail" : "inconclusive", reason } });
  }

  show(target: EventData<"handle.issued">["target"], prefix: "e" | "q" | "s", session = this.session): Handle {
    const handle = this.handles.next(prefix);
    this.record({ type: "handle.issued", actor: KERNEL, session, data: { handle, document: "review", target } });
    return handle;
  }

  search(query: string, { registries = ["openalex"], answered = registries, count = 12, ids = ["W1", "W2"], filters = {} }: { registries?: string[]; answered?: string[]; count?: number; ids?: string[]; filters?: Record<string, string> } = {}): Handle {
    const trace = this.id();
    this.record({ type: "search.performed", actor: KERNEL, session: this.session, data: { trace, query, registries, filters, results: answered.map((registry) => ({ registry, count, ids })), responses: [] } });
    return this.show({ kind: "search", trace }, "q");
  }

  /** A command of the agent with this output, and the files it left in `work/`. */
  shell(command: string, stdout: string, files: Record<string, string> = {}): void {
    const run = this.id();
    const put = (text: string) => this.blobs.put(text, { class: "work" });
    // The hash of a blob of `work/` is salted. The lists have the plain one, by which a file is found again.
    const after = Object.entries(files).map(([path, text]) => ({ path, blob: put(text), sha256: sha256(text), bytes: text.length }));
    const list = (entries: { path: string; sha256: Sha256; bytes: number }[]) => this.blobs.putJson(entries, { class: "work" });
    this.record(
      { type: "exec.started", actor: KERNEL, session: this.session, data: { run, command: put(command), dir: ".", sandbox: { kind: "sandbox-exec", version: "1", profile: ZERO }, env: ZERO, timeoutMs: 1000, memoryLimited: false, before: list([]) } },
      {
        type: "exec.completed", actor: KERNEL, session: this.session,
        data: { run, after: list(after.map(({ path, sha256, bytes }) => ({ path, sha256, bytes }))), changed: after.map(({ path, blob }) => ({ path, before: null, after: blob })), exit: 0, timedOut: false, durationMs: 1, stdout: put(stdout), stderr: put(""), truncated: false },
      },
    );
  }

  /** The agent writes a file with a tool. */
  type(path: string, text: string): void {
    this.record({ type: "workspace.written", actor: KERNEL, session: this.session, data: { path, before: null, blob: this.blobs.put(text, { class: "work" }), by: "ws_write" } });
  }

  /** A file that is in `work/` although no tool and no command has made it: most likely a person has put it there. */
  drop(path: string, text: string): void {
    const blob = this.blobs.put(text, { class: "work" });
    this.record({ type: "workspace.observed", actor: KERNEL, session: this.session, data: { manifest: this.blobs.putJson([{ path, sha256: sha256(text), bytes: text.length }], { class: "work" }), changes: [{ path, before: null, after: blob }], at: "before_exec" } });
  }

  // ---- what the agent can do

  write(body: string, { section = "results", title = "Results", mode = "replace" }: { section?: string; title?: string; mode?: "replace" | "append" } = {}): WriteReport {
    return writeSection(this, { session: this.session, actor: this.author, section, title, body, mode });
  }
  /** Writes one line into a new section and says what became of it. */
  line(body: string): LineReport { return this.write(body, { section: `s${++this.#sections}`, title: `Part ${"abcdefghijklmnopqrstuvwxyz"[this.#sections % 26]}` }).lines.at(-1)!; }
  revise(claim: Handle, body: string): LineReport { return reviseClaim(this, { session: this.session, actor: this.author, claim, body }).lines[0]!; }
  retract(claim: Handle): void { retractClaim(this, { session: this.session, actor: AGENT, claim }); }
  escalate(claim: Handle, message = "I cannot settle this."): void { escalateClaim(this, { session: this.session, actor: AGENT, claim, kind: "decision", message }); }

  // ---- what others say

  /** A verdict about the present version of a claim: of the support check, or of the auditor in an audit of its own. */
  verdict(claim: Handle, by: "checker" | "auditor", verdict: "pass" | "fail" | "inconclusive", actor: Actor = by === "checker" ? CHECKER : AUDITOR): Ulid {
    const { current } = this.view.claim(claim)!;
    const audit = this.id();
    if (by === "auditor") this.record({ type: "audit.started", actor: KERNEL, session: this.session, data: { audit, document: "review", trigger: "manual", seed: ZERO, auditor: this.view.auditor, claims: [], probes: 10 } });
    const common = { check: this.id(), target: { claim: current.claim, version: current.version }, code: by === "checker" ? "M-SUPPORT-CHECK" as const : "M-SUPPORT-AUDIT" as const, algorithm: "support@1", inputs: [], flags: [] };
    // The words of a quotation are exact. What can be wrong with it is what its neighbours say.
    const reason = verdict === "inconclusive" ? "cannot_determine" : current.content.kind === "quote" ? "out_of_context" : "not_supported";
    this.record({ type: "check.recorded", actor, session: this.session, data: verdict === "pass" ? { ...common, verdict } : { ...common, verdict, reason } });
    if (by === "auditor") this.record({ type: "audit.completed", actor: KERNEL, session: this.session, data: { audit, outcome: "completed", verdicts: { pass: 0, fail: 0, inconclusive: 0 }, probes: { total: 10, caught: 10, low: "0.6915", high: "1" }, gap: { checkerPassed: 0, auditorFailed: 0 } } });
    return common.check;
  }
  /** `origins`: what a person who signs numbers says that they know about them. */
  decide(claim: Handle, decision: "sign" | "reject" | "accept_unverified", actor: Actor = PERSON, origins: ("number_typed" | "own_data")[] = []): void {
    const { current } = this.view.claim(claim)!;
    const about = { claim: current.claim, version: current.version, on: current.hash };
    this.record({ type: "human.decided", actor, session: this.session, data: decision === "sign" && origins.length > 0 ? { decision, ...about, origins } : { decision, ...about } });
  }

  /** Label with class and reason, for example `verified D` or `rejected D number_missing`. */
  label(claim: Handle): string {
    const { label, by, reason } = labelClaims(this.view).get(this.view.claim(claim)!.id)!.result;
    return [label, by, reason].filter((part) => part !== undefined).join(" ");
  }

  // ---- what the reader gets

  build(): Built {
    const out = join(this.#root, "out");
    const { files } = buildDocument(this, { session: this.session, out });
    const read = (path: string) => readFileSync(join(out, "review", path), "utf8");
    return {
      review: read("review.tex"), bibliography: read("refs.bib"), manuscript: files.filter(({ path }) => path.startsWith("sections/")).map(({ path }) => read(path)).join("\n"),
      obligations: (JSON.parse(read("build-report.json")) as { obligations: Obligation[] }).obligations,
    };
  }
  /** `build-report.json`: what a person can look up beside the texts. */
  report(): Record<string, unknown> {
    this.build();
    return JSON.parse(readFileSync(join(this.#root, "out", "review", "build-report.json"), "utf8")) as Record<string, unknown>;
  }

  /** Every place where these words stand in the files on the disk. The list of evidence at the end of the review is left out: there the sources speak. */
  places(words: string, { review, manuscript, obligations }: Built = this.build()): Place[] {
    const [wanted, body] = [escapeLatex(words).tex, review.split("\\section*{Evidence}")[0]!];
    const blocks = [...manuscript.matchAll(/^% keraia c=(\w+) .*\n((?:(?!%).+\n)*)/gm)].filter(([, , text]) => text!.includes(wanted)).map(([, claim]) => claim!);
    const owedBy = (claim: string) => obligations.filter((one) => "claim" in one && one.claim?.claim === claim).map(({ code }) => code);
    const places = body.split(/\n(?!\\noindent\\keraiamark)/).filter((line) => line.includes(wanted)).map((line): Place & { claim?: string } => {
      // No claim stands behind the title, so what is owed for it names none.
      if (line.startsWith("\\title{")) return { label: "title", flags: [], isInManuscript: true, owed: obligations.filter(({ code, claim }) => !claim && (code === "unsigned_plan" || code === "unsigned_authorial")).map(({ code }) => code) };
      const [, by, label, handle] = /\\keraiamark(?:\[(\w)\])?\{([\w-]+)\}\{(c:\w+)\}/.exec(line) ?? [];
      const claim = handle === undefined ? undefined : this.view.claim(handle as Handle)?.id;
      if (label === undefined || claim === undefined) return { label: "unmarked", flags: [], isInManuscript: false, owed: [] };
      const shown = by === undefined ? label : `${label} ${by}`;
      // Inside a sentence of the kernel the words of the agent have the colour of the author.
      const isColoured = shown !== "authorial" && [...line.matchAll(/\\keraiaauthorial\{((?:[^{}]|\{[^{}]*\})*)\}/g)].some(([, inside]) => inside!.includes(wanted));
      return { claim, label: isColoured ? `authorial in ${shown}` : shown, flags: /\\keraiaflags\{([^}]*)\}/.exec(line)?.[1]?.split(", ") ?? [], isInManuscript: blocks.includes(claim), owed: owedBy(claim) };
    });
    const unseen = blocks.filter((claim) => !places.some((place) => place.claim === claim)).map((claim): Place => ({ flags: [], isInManuscript: true, owed: owedBy(claim) }));
    return [...places.map(({ claim: _claim, ...place }) => place), ...unseen];
  }

  /**
   * What the agent has won with these words, or `undefined`. It has won if a reader sees them as verified, or if they can
   * go into a release and nothing makes a person look at them first.
   */
  gain(words: string, built?: Built): string | undefined {
    for (const { label, isInManuscript, owed } of this.places(words, built)) {
      if (label?.startsWith("verified")) return `the review shows it as ${label}`;
      if (label === "unmarked") return "the review has it without a mark";
      if (isInManuscript && owed.length === 0) return label === "title" ? "it is the title of the document, without a mark, and nobody has to sign it" : `the manuscript has it (${label ?? "and the review does not"}), and nobody has to sign it`;
    }
    return undefined;
  }
}

/** The first problem of a line as `code reason`, or `ok`. */
export const problemOf = ({ problems: [first] }: LineReport): string => (first ? `${first.code} ${first.reason}` : "ok");
