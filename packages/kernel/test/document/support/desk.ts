// SPDX-License-Identifier: AGPL-3.0-only

// A real project on disk, without fakes: ledger, blobs, handles and commands are those of the kernel. Only what other
// parts of the kernel record (sources, their checks, verdicts of models, decisions of people) is written here as events.

import type { Actor, BlobRef, CheckMethod, CheckReason, EventData, Flag, Handle, LedgerEvent, NewEvent, OwnNumbers, SectionKind, Sha256, SourceId, TextStructure, Ulid } from "@keraia/schema";
import { newUlid } from "../../../src/core/index.ts";
import {
  type ClaimStatus, type DocumentView, type Kernel, type LineReport, type WriteReport, labelClaims, retractClaim, reviseClaim, segmentSnapshot, viewOf, writeSection,
} from "../../../src/document/index.ts";
import { initProject } from "../../../src/project/index.ts";
import { type Project, openProject } from "../../support/project.ts";
import { fakeRuntime, tempDir } from "../../support/env.ts";
import { KERNEL } from "../../support/events.ts";
export { KERNEL };

export const MODEL: Actor = { kind: "model", role: "generator", provider: "faux", model: "gen-1", family: "faux/a" };
const ZERO: Sha256 = `sha256:${"0".repeat(64)}`;
export const PERSON: Actor = { kind: "human", username: "reader" };
export const auditor = (model = "judge-1"): Actor => ({ kind: "model", role: "auditor", provider: "faux", model, family: "faux/b" });
const CHECKER: Actor = { kind: "tool", name: "minicheck", version: "1" };

export interface Paper {
  id?: SourceId;
  /** Paragraphs of the text, each long enough to be a fragment of its own or joined as the segmenter does. */
  text: string;
  /** The file that was read; by default every source has its own. */
  file?: string;
  structure?: Partial<TextStructure>;
  section?: SectionKind;
  origin?: EventData<"snapshot.stored">["origin"];
  redistributable?: boolean;
  /** What else is on record about the read: an address, a date. */
  stored?: Partial<EventData<"snapshot.stored">>;
  csl?: Record<string, unknown>;
  hidden?: boolean;
  /** The file and its text are on record already, so nobody extracts them again. */
  isKnown?: boolean;
  checks?: Partial<Record<"D-ID" | "D-SNAPSHOT-ID" | "D-RETRACT" | "D-WEB-ID", CheckReason | "pass" | null>>;
}

export interface DeskOptions { title?: string; language?: string; auditor?: boolean; /** Nobody reads the plan: the kernel confirms it. */ unread?: boolean; policy?: Record<string, Record<string, unknown>>; seed?: number }

const role = { method: "llm" as const, provider: "faux", model: "gen-1", family: "faux/a", endpoint: "local" as const };

export class Desk implements Kernel {
  readonly project: Project;
  readonly runtime;
  session: Ulid;
  #plans = 0;

  constructor(options: DeskOptions = {}) {
    this.runtime = fakeRuntime(options.seed ?? 1);
    const root = tempDir();
    initProject(root, { name: "desk", runtime: this.runtime });
    this.project = openProject(root, { config: { project: { name: "desk" } }, policy: { schema: "keraia/policy@1", ...options.policy }, runtime: this.runtime });
    this.session = this.id();
    this.#auditor = options.auditor ?? false;
    this.start(this.session);
    const plan = this.id();
    this.#plans++;
    // The document is called by the question of its plan, and a person has read it there.
    const title = options.title ?? "Retrieval and factuality";
    this.record(
      { type: "plan.recorded", actor: MODEL, session: this.session, data: { plan, document: "review", version: 1, question: title, scope: { registries: ["openalex"], include: [], exclude: [] }, outline: [{ section: "results", title: "Results" }, { section: "limits", title: "Limits" }] } },
      { type: "plan.confirmed", actor: options.unread ? KERNEL : PERSON, session: this.session, data: { plan, auto: options.unread ?? false } },
      { type: "document.created", actor: KERNEL, session: this.session, data: { document: "review", title, language: options.language ?? "en", plan } },
    );
  }

  readonly #auditor: boolean;
  #audit: Ulid | null = null;
  #prompt: Sha256 | undefined;

  get ledger() { return this.project.ledger; }
  get blobs() { return this.project.blobs; }
  get handles() { return this.project.handles; }
  get view(): DocumentView { return viewOf(this, this.session); }
  id(): Ulid { return newUlid(this.runtime); }
  record(...events: NewEvent[]): readonly LedgerEvent[] { return this.ledger.append(events); }

  /** `judge` is the model that audits in this session, with the text of its prompt; `null` means that nobody does. */
  start(session: Ulid, continues?: { session: Ulid; seq: number }, judge: string | null = this.#auditor ? "judge-1" : null, prompt?: string, policy: Sha256 = this.project.policyHash): void {
    const [schemas, asked] = [this.blobs.put("[]", { class: "public" }), prompt === undefined ? undefined : this.blobs.put(prompt, { class: "public" })];
    this.record({
      type: "session.started", actor: KERNEL, session,
      data: {
        document: "review", ...(continues && { continues }), config: this.project.configHash, policy, prompts: { ...(asked && { auditor: asked }) }, tools: { names: [], schemas }, plugins: [],
        roles: { generator: role, extractor: role, checker: role, auditor: judge === null ? { method: "none" } : { ...role, model: judge, family: "faux/b" } }, algorithms: {}, sandbox: { active: true, kind: "bwrap", version: "1" },
      },
    });
    this.#prompt = asked?.sha256;
  }

  /** The next session of the document, perhaps with another auditor, prompt or policy. */
  continue(judge?: string | null, prompt?: string, policy?: Sha256): void {
    const [session, before] = [this.id(), this.session];
    this.start(session, { session: before, seq: this.ledger.head.seq }, judge, prompt, policy);
    this.session = session;
  }

  /** Starts an audit by the auditor of the session. A verdict given outside of an audit gets a complete one of its own. */
  startAudit(): void {
    this.#audit = this.id();
    this.record({ type: "audit.started", actor: KERNEL, session: this.session, data: { audit: this.#audit, document: "review", trigger: "manual", seed: ZERO, auditor: this.view.auditor, ...(this.#prompt && { prompt: this.#prompt }), claims: [], probes: 10 } });
  }
  endAudit(outcome: "completed" | "aborted" = "completed"): void {
    const verdicts = { pass: 0, fail: 0, inconclusive: 0 };
    const since = this.ledger.events.findIndex(({ type, data }) => type === "audit.started" && data.audit === this.#audit);
    for (const { type, data } of this.ledger.events.slice(since)) if (type === "check.recorded" && data.code === "M-SUPPORT-AUDIT") verdicts[data.verdict]++;
    this.record({ type: "audit.completed", actor: KERNEL, session: this.session, data: { audit: this.#audit!, outcome, verdicts, probes: { total: 10, caught: 10, low: "0.6915", high: "1" }, gap: { checkerPassed: 0, auditorFailed: 0 } } });
    this.#audit = null;
  }

  /** Another branch that leaves the current session after its last event. */
  branch(): Ulid {
    const session = this.id();
    this.record({ type: "session.branched", actor: PERSON, session, data: { document: "review", parent: this.session, from: this.ledger.head.seq } });
    this.start(session);
    return session;
  }

  /** Registers a paper and shows its fragments. Returns their handles in order. */
  paper(paper: Paper): Handle[] {
    const id = paper.id ?? "doi:10.1000/dense";
    const origin = paper.origin ?? "oa:acl";
    const structure: TextStructure = { pages: [], sections: paper.section ? [{ start: 0, end: [...paper.text].length, label: "Section", kind: paper.section }] : [], references: null, citations: [], ...paper.structure };
    const label = { class: "source_text" as const, sources: [id] };
    const access = origin === "registry:abstract" ? "abstract" : origin === "registry:metadata" ? "metadata" : "full_text";
    const [content, text, shape] = [this.blobs.put(paper.file ?? `bytes of ${id}\n${paper.text}`, label), this.blobs.put(paper.text, label), this.blobs.putJson(structure, label)];
    const csl = this.blobs.putJson(paper.csl ?? { type: "paper-conference", title: "Dense Passage Retrieval", author: [{ family: "Karpukhin", given: "Vladimir" }], issued: { "date-parts": [[2020]] }, "container-title": "Proceedings of EMNLP" }, { class: "public" });
    const segmented = segmentSnapshot(this.blobs, { snapshot: content.sha256, text, structure: shape, access }, this.runtime);
    this.record(
      { type: "source.registered", actor: KERNEL, session: this.session, data: { source: id, aliases: [], csl, cslOrigin: "registry", via: origin === "web" ? "web" : "registry", responses: [] } },
      {
        type: "snapshot.stored", actor: KERNEL, session: this.session,
        data: { content, source: id, readAs: origin === "web" ? `url:${id.slice(4)}@2026-12-03T10:00:00.000Z` : id.startsWith("doi:") ? id : "doi:10.1000/x", readVersion: "published", origin, fetchedAt: "2026-12-03T10:00:00.000Z", contentType: "text/plain", bytes: 1, access, license: { spdx: null, via: "test" }, redistributable: paper.redistributable ?? true, attempts: [], ...paper.stored },
      },
      ...(paper.isKnown ? [] : [{ type: "snapshot.extracted" as const, actor: KERNEL, session: this.session, data: { snapshot: content.sha256, outcome: "ok" as const, text, structure: shape, extractor: { name: "test", version: "1", params: ZERO }, ...(paper.hidden && { hidden: { elements: 1, chars: 9 } }) } }]),
      { ...segmented, session: this.session },
    );
    const defaults = origin === "web" ? { "D-WEB-ID": "pass" as const } : { "D-ID": "pass" as const, "D-SNAPSHOT-ID": "pass" as const, "D-RETRACT": "pass" as const };
    for (const [code, reason] of Object.entries({ ...defaults, ...paper.checks })) if (reason) this.checkSource(id, code as "D-ID", reason, content.sha256);
    return segmented.data.fragments.map((fragment) => this.show({ kind: "fragment", fragment: fragment.id, snapshot: content.sha256 }, "e"));
  }

  // ---- work/

  #work(text: string) { return this.blobs.put(text, { class: "work" }); }
  /** The agent writes a file with a tool; `before` is what it replaces. */
  type(path: string, text: string, { before, by = "ws_write" }: { before?: EventData<"workspace.written">["before"]; by?: EventData<"workspace.written">["by"] } = {}): BlobRef {
    const blob = this.#work(text);
    this.record({ type: "workspace.written", actor: KERNEL, session: this.session, data: { path, before: before ?? null, blob, by } });
    return blob;
  }
  /** Changes that neither a tool nor a command has made, most likely a person. `null`: a file is gone. */
  drop(files: Record<string, string | null>, more: Partial<EventData<"workspace.observed">> = {}): void {
    const { files: known } = this.view.state.work;
    const changes = Object.entries(files).map(([path, text]) => ({ path, before: known.get(path)?.at(-1)?.blob ?? null, after: text === null ? null : this.#work(text) }));
    this.record({ type: "workspace.observed", actor: KERNEL, session: this.session, data: { manifest: this.#work("[]"), changes, at: "before_exec", ...more } });
  }
  /** A command, what it printed, and the files that it wrote. */
  shell(command: string, stdout: string, files: Record<string, string> = {}): Ulid {
    const run = this.id();
    this.record(
      { type: "exec.started", actor: KERNEL, session: this.session, data: { run, command: this.#work(command), dir: ".", sandbox: { kind: "bwrap", version: "1", profile: ZERO }, env: ZERO, timeoutMs: 1000, memoryLimited: false, before: this.#work("[]") } },
      { type: "exec.completed", actor: KERNEL, session: this.session, data: { run, after: this.#work("[]"), changed: Object.entries(files).map(([path, text]) => ({ path, before: null, after: this.#work(text) })), exit: 0, timedOut: false, durationMs: 5, stdout: this.#work(stdout), stderr: this.#work(""), truncated: false } },
    );
    return run;
  }

  checkSource(source: SourceId, code: "D-ID" | "D-SNAPSHOT-ID" | "D-RETRACT" | "D-WEB-ID" | "D-VERSION", reason: CheckReason | "pass" | "reinstated", snapshot?: Sha256, flags: EventData<"check.recorded">["flags"] = []): void {
    const common = { check: this.id(), target: { source, ...(snapshot && { snapshot }) }, code, algorithm: `${code}@1`, inputs: [], flags };
    this.record({ type: "check.recorded", actor: KERNEL, session: this.session, data: reason === "pass" ? { ...common, verdict: "pass" } : reason === "reinstated" ? { ...common, verdict: "pass", reinstated: true } : { ...common, verdict: ["retracted", "withdrawn", "not_found", "title_mismatch", "newer_version", "published_version", "other_work"].includes(reason) ? "fail" : "inconclusive", reason } });
  }

  show(target: EventData<"handle.issued">["target"], prefix: "e" | "q" | "s", session = this.session): Handle {
    const handle = this.handles.next(prefix);
    this.record({ type: "handle.issued", actor: KERNEL, session, data: { handle, document: "review", target } });
    return handle;
  }

  search(query: string, registries = ["openalex"], answered = registries, filters: Record<string, string> = {}): Handle {
    const trace = this.id();
    this.record({ type: "search.performed", actor: KERNEL, session: this.session, data: { trace, query, registries, filters, results: answered.map((registry) => ({ registry, count: 12, ids: ["W1", "W2"] })), responses: [] } });
    return this.show({ kind: "search", trace }, "q");
  }

  write(body: string, options: { section?: string; title?: string; mode?: "replace" | "append"; actor?: Actor } = {}): WriteReport {
    return writeSection(this, { session: this.session, actor: options.actor ?? MODEL, section: options.section ?? "results", title: options.title ?? "Results", body, mode: options.mode ?? "replace" });
  }
  /** Writes one line in a section of its own and returns what became of it. */
  line(body: string, options: Parameters<Desk["write"]>[1] = {}): LineReport {
    return this.write(body, { section: `s${this.#plans++}`, ...options }).lines.at(-1)!;
  }
  revise(claim: Handle, body: string, actor: Actor = MODEL): WriteReport { return reviseClaim(this, { session: this.session, actor, claim, body }); }
  retract(claim: Handle, actor: Actor = MODEL) { return retractClaim(this, { session: this.session, actor, claim }); }

  verdict(claim: Handle, code: "M-SUPPORT-CHECK" | "M-SUPPORT-AUDIT", verdict: "pass" | "fail" | "inconclusive", actor?: Actor, { reason, method, flags = [] }: { reason?: CheckReason; method?: CheckMethod; flags?: Flag[] } = {}): Ulid {
    const alone = code === "M-SUPPORT-AUDIT" && this.#audit === null && this.view.auditor.method !== "none";
    if (alone) this.startAudit();
    const { current } = this.view.claim(claim)!;
    const common = { check: this.id(), target: { claim: current.claim, version: current.version }, code, algorithm: "support@1", inputs: [], flags, ...(method && { method }) };
    this.record({ type: "check.recorded", actor: actor ?? (code === "M-SUPPORT-CHECK" ? CHECKER : auditor()), session: this.session, data: verdict === "pass" ? { ...common, verdict } : { ...common, verdict, reason: reason ?? (verdict === "fail" ? "not_supported" : "cannot_determine") } });
    if (alone) this.endAudit();
    return common.check;
  }

  decide(claim: Handle, decision: "sign" | "reject" | "accept_unverified" | "request_revision" | "retract", actor: Actor = PERSON): void {
    const { current } = this.view.claim(claim)!;
    this.record({ type: "human.decided", actor, session: this.session, data: { decision, claim: current.claim, version: current.version, on: current.hash } });
  }
  /** Signs numbers and says that they are the agent's own. */
  signOwn(claim: Handle, ...origins: OwnNumbers[]): void {
    const { current } = this.view.claim(claim)!;
    this.record({ type: "human.decided", actor: PERSON, session: this.session, data: { decision: "sign", claim: current.claim, version: current.version, on: current.hash, origins } });
  }
  /** Signs although the auditor gave this verdict. */
  signAgainst(claim: Handle, against: Ulid): void {
    const { current } = this.view.claim(claim)!;
    this.record({ type: "human.decided", actor: PERSON, session: this.session, data: { decision: "sign", claim: current.claim, version: current.version, on: current.hash, against, reason: "The table says so." } });
  }
  override(claim: Handle, check: "D-ID" | "D-RETRACT", source: SourceId, reason: CheckReason): void {
    const { current } = this.view.claim(claim)!;
    this.record({ type: "human.decided", actor: PERSON, session: this.session, data: { decision: "override", claim: current.claim, version: current.version, on: current.hash, check, source, observed: { verdict: ["retracted", "withdrawn", "not_found"].includes(reason) ? "fail" : "inconclusive", reason }, reason: "It is the subject." } });
  }

  status(claim: Handle): ClaimStatus { return labelClaims(this.view).get(this.view.claim(claim)!.id)!; }
  /** Label with class and reason, for example `verified D` or `rejected D number_missing`. */
  label(claim: Handle): string {
    const { label, by, reason } = this.status(claim).result;
    return [label, by, reason].filter((part) => part !== undefined).join(" ");
  }
}

/** The first problem of a line as `code reason`, or `ok`. */
export const problemOf = (report: LineReport): string => (report.problems[0] ? `${report.problems[0].code} ${report.problems[0].reason}` : "ok");
