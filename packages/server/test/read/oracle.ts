// SPDX-License-Identifier: AGPL-3.0-only

// ORACLE (catalogue, section 5): labels computed a second time, from the events alone.
//
// Written from packages/schema/EVENTS.md, docs/api/README.md 4.6 and spec 6.8, without reading the label function of the
// kernel, and it imports nothing from it. Do not "fix" it by looking there: a difference is a defect of one of the two,
// or of the text both were written from. It is slow and plain on purpose. Where the documents say nothing, the comment
// says `silent`; test/read/oracle.test.ts names those places again.

import type { EventData, EventType, LedgerEvent, SourceId, Ulid } from "@keraia/schema";

export type Label = "verified" | "rejected" | "unverified" | "accepted_unverified" | "authorial" | "pending";
export interface OracleLabel {
  claim: Ulid;
  version: number;
  state: "active" | "retracted" | "parked" | "escalated";
  /** `undefined` for a retracted claim: it has none. */
  label?: Label;
  by?: "D" | "M" | "H";
  /** Every reason that alone would have led to `rejected`. Silent: which one is shown when there are several. */
  reasons: readonly string[];
  /** For `pending`: the checks without a result that counts, sorted, and `premise`. */
  missing: readonly string[];
}

type Of<T extends EventType> = LedgerEvent<T>;
type Check = Of<"check.recorded">;
type Version = Of<"claim.asserted"> | Of<"claim.revised">;
interface Claim { id: Ulid; versions: Version[]; state: OracleLabel["state"]; escalation?: Ulid }

/** Checks a result of which has to count before anything is said about a claim of this kind. Silent: no document has this table. */
const EVERY = ["D-KIND", "D-LINT-CITE", "D-LINT-QUOTE", "D-GLYPH"];
const WITH_HANDLES = [...EVERY, "D-HANDLE", "D-READ-ORDER", "D-NUM"];
const WITH_EVIDENCE = [...WITH_HANDLES, "D-ANCHOR", "D-QUOTE-LEN", "D-EVIDENCE-SECTION", "D-MOVE"];
const REQUIRED: Readonly<Record<EventData<"claim.asserted">["kind"], readonly string[]>> = {
  quote: WITH_EVIDENCE, paraphrase: WITH_EVIDENCE, absence: WITH_HANDLES, inference: WITH_HANDLES, authorial: [...EVERY, "D-NUM-AUTHORIAL"],
};
/** Spec 6.8: a failure of these rejects, and no person can lift it. */
const BINDING = ["D-HANDLE", "D-READ-ORDER", "D-ANCHOR", "D-QUOTE-LEN", "D-EVIDENCE-SECTION", "D-NUM", "D-LINT-CITE", "D-LINT-QUOTE", "D-GLYPH", "D-KIND", "D-MOVE"];
/** EVENTS.md, "Several results of one check". */
const READS_GLOSSARY = ["D-NUM", "D-NUM-AUTHORIAL", "D-NUM-RUN"];
const READS_POLICY = [...READS_GLOSSARY, "D-QUOTE-LEN", "D-ACCESS"];
const TECHNICAL = ["offline", "timeout", "worker_unavailable", "checker_error", "malformed_output", "provider_refusal", "provider_error", "model_mismatch"];

/** history(S): what S recorded, what its parents recorded up to the parent position, and what belongs to no session. */
export function historyOf(events: readonly LedgerEvent[], session: Ulid): LedgerEvent[] {
  const until = new Map<Ulid, number>();
  for (let [at, limit]: [Ulid | undefined, number] = [session, Infinity]; at !== undefined && !until.has(at);) {
    until.set(at, limit);
    const began = events.find((event): event is Of<"session.started" | "session.branched"> => event.session === at && (event.type === "session.branched" || event.type === "session.started"));
    const before = began?.type === "session.branched" ? { session: began.data.parent, seq: began.data.from } : began?.data.continues;
    [at, limit] = [before?.session, Math.min(limit, before?.seq ?? -1)];
  }
  return events.filter((event) => event.session === undefined || event.seq <= (until.get(event.session) ?? -1));
}

/** The session at the head of the active branch: chosen by a person, or grown from the head before. */
export function activeBranch(events: readonly LedgerEvent[], document: string): Ulid | undefined {
  let head: Ulid | undefined;
  let created = false;
  const branched = new Set<Ulid>();
  for (const event of events) {
    if (event.type === "document.created" && event.data.document === document) created = true;
    else if (event.type === "document.branch_selected" && event.data.document === document) head = event.data.branch;
    else if (event.type === "session.branched") branched.add(event.session!);
    else if (event.type === "session.started" && event.data.document === document && !branched.has(event.session!)) {
      // Silent: a session that continues nothing. Before the document exists there is no branch it could leave.
      const { continues } = event.data;
      if (continues ? continues.session === head : head === undefined || !created) head = event.session;
    }
  }
  return head;
}

/** The labels of a document as they stand after the last of `events`, on its active branch or on the one given. */
export function oracle(events: readonly LedgerEvent[], document: string, branch = activeBranch(events, document)): Map<Ulid, OracleLabel> {
  if (branch === undefined) return new Map();
  return new Oracle(events, historyOf(events, branch), document, branch).all();
}

class Oracle {
  /** Facts about sources hold for the project: a retraction found on one branch is one on every other. */
  readonly #project: readonly LedgerEvent[];
  /** The history of the branch. */
  readonly #events: readonly LedgerEvent[];
  readonly #document: string;
  readonly #session: Of<"session.started">;
  readonly #claims = new Map<Ulid, Claim>();
  readonly #labels = new Map<Ulid, OracleLabel>();

  constructor(project: readonly LedgerEvent[], events: readonly LedgerEvent[], document: string, branch: Ulid) {
    this.#project = project;
    this.#events = events;
    this.#document = document;
    const session = this.#of("session.started").find((event) => event.session === branch);
    if (!session) throw new Error(`no session ${branch}`);
    this.#session = session;
    for (const event of events) this.#fold(event);
  }

  #of<T extends EventType>(type: T, events = this.#events): Of<T>[] {
    return events.filter((event) => event.type === type) as LedgerEvent[] as Of<T>[];
  }

  #fold(event: LedgerEvent): void {
    if (event.type === "claim.asserted") {
      if (event.data.document === this.#document) this.#claims.set(event.data.claim, { id: event.data.claim, versions: [event], state: "active" });
    } else if (event.type === "claim.revised" || event.type === "claim.retracted" || event.type === "claim.parked" || event.type === "claim.escalated") {
      const claim = this.#claims.get(event.data.claim);
      if (!claim) return;
      if (event.type === "claim.revised") { claim.versions.push(event); claim.state = "active"; }
      else if (event.type === "claim.retracted") claim.state = "retracted";
      else if (event.type === "claim.parked") claim.state = "parked";
      else { claim.state = "escalated"; claim.escalation = event.data.escalation; }
    } else if (event.type === "escalation.answered") {
      for (const claim of this.#claims.values()) if (claim.state === "escalated" && claim.escalation === event.data.escalation) claim.state = "active";
    }
  }

  all(): Map<Ulid, OracleLabel> {
    for (const id of this.#claims.keys()) this.#label(id);
    return this.#labels;
  }

  /** The label of the present version. Premises first; a circle cannot arise, because a premise is older than its inference. */
  #label(id: Ulid): OracleLabel {
    const known = this.#labels.get(id);
    if (known) return known;
    const { versions, state } = this.#claims.get(id)!;
    const version = versions.at(-1)!;
    const result: OracleLabel = { claim: id, version: version.data.version, state, reasons: [], missing: [], ...(state !== "retracted" && this.#judge(version)) };
    this.#labels.set(id, result);
    return result;
  }

  #judge(version: Version): Pick<OracleLabel, "label" | "by" | "reasons" | "missing"> {
    const { kind, premises = [] } = version.data;
    const rejected = (by: "D" | "M" | "H", reasons: string[]) => ({ label: "rejected" as const, by, reasons, missing: [] });

    // A claim known to be wrong is rejected at once, whatever else is missing: the kernel's report says so against the
    // order of spec 6.8, and EVENTS.md says it of the auditor ("a `fail` counts at once").
    const results = new Map(REQUIRED[kind].map((code) => [code, this.#computed(version, code)]));
    const failed = BINDING.map((code) => results.get(code)).filter((check) => check?.data.verdict === "fail");
    if (failed.length > 0) return rejected("D", failed.map(reasonOf));
    const decision = this.#decision(version);
    if (decision?.decision === "reject") return rejected("H", []);

    const sources = this.#sources(version);
    const open = sources.filter((source) => !source.result || !this.#lifted(version, source));
    const refuted = open.filter(({ result }) => result?.data.verdict === "fail").map(({ result }) => reasonOf(result));
    if (refuted.length > 0) return rejected("D", refuted);

    const missing = [...results].filter(([, result]) => !result).map(([code]) => code);
    missing.push(...sources.filter(({ result }) => !result).map(({ code }) => code));
    const unresolved = [...open.map(({ result }) => result), ...BINDING.map((code) => results.get(code))].some((result) => result?.data.verdict === "inconclusive");

    // EVENTS.md, "Signing against the auditor": a signature does not lift a `fail` that it does not name. So it says of every claim.
    const verdict = this.#audited(version);
    const against = decision?.decision === "sign" && "against" in decision ? decision.against : undefined;
    const refused = verdict?.data.verdict === "fail" && against !== verdict.data.check;
    const signed = decision?.decision === "sign" && !refused;
    let base: Pick<OracleLabel, "label" | "by"> = { label: "unverified" };
    if (kind === "authorial") base = { label: "authorial" };
    else if (kind === "quote" || kind === "absence") {
      if (!unresolved) base = { label: "verified", by: "D" };
    } else if (kind === "inference") {
      const broken = premises.map((premise) => this.#broken(version, premise)).filter((reason) => reason !== undefined);
      if (broken.length > 0) return rejected("D", broken);
      const labels = premises.map((premise) => this.#label(premise).label);
      if (labels.includes("pending")) missing.push("premise");
      // Plan, section 5: a conclusion is as good as its premises, and all of them have to be verified.
      if (!unresolved && labels.every((label) => label === "verified") && signed) base = { label: "verified", by: "H" };
    } else {
      // The order of spec 6.8: an open source or a text out of reach first, then the person, then the auditor. The verdict is
      // missing only where it would decide (silent). The checker decides nothing, although AUDIT-10 calls a claim without its
      // verdict pending.
      if (!unresolved && this.#supportable(version)) {
        if (refused) return rejected("M", [reasonOf(verdict)]);
        if (signed) base = { label: "verified", by: "H" };
        else if (verdict?.data.verdict === "pass") base = { label: "verified", by: "M" };
        else if (!verdict && this.#session.data.roles.auditor.method !== "none") missing.push("M-SUPPORT-AUDIT");
      }
    }
    if (missing.length > 0) return { label: "pending", reasons: [], missing: [...new Set(missing)].sort() };
    if (base.label === "unverified" && decision?.decision === "accept_unverified") return { label: "accepted_unverified", reasons: [], missing: [] };
    return { ...base, reasons: [], missing: [] };
  }

  // ---- which of several results counts

  #about(version: Version): Check[] {
    // Without a session a result counts for neither of two branches that both have this version.
    return this.#of("check.recorded").filter(({ session, data: { target } }) => session !== undefined && "claim" in target && target.claim === version.data.claim && target.version === version.data.version);
  }

  /** A check that can be computed from the ledger: the last result that rests on the present glossary and policy (README 4.6). */
  #computed(version: Version, code: string): Check | undefined {
    const glossary = this.#of("glossary.updated").filter(({ actor }) => actor.kind === "human").at(-1)?.seq ?? -1;
    const policyOf = (check: Check) => this.#of("session.started").find(({ session }) => session === check.session)?.data.policy;
    return this.#about(version).filter((check) => check.data.code === code && check.actor.kind === "kernel"
      && !(READS_GLOSSARY.includes(code) && check.seq < glossary) && !(READS_POLICY.includes(code) && policyOf(check) !== this.#session.data.policy)).at(-1);
  }

  /** The source checks a version needs, each with the result that counts. */
  #sources(version: Version): { source: SourceId; code: string; result: Check | undefined }[] {
    const needed = new Map<string, { source: SourceId; code: string; result: Check | undefined }>();
    for (const { stored } of this.#evidence(version)) {
      const [source, snapshot] = [this.#canonical(stored.data.source), stored.data.content.sha256];
      // Silent: a record of a registry is its own snapshot, so nobody has to ask whether it belongs to another work.
      const optional = stored.data.origin.startsWith("registry:") ? ["D-SNAPSHOT-ID"] : [];
      for (const code of stored.data.origin === "web" ? ["D-WEB-ID"] : ["D-ID", "D-SNAPSHOT-ID", "D-RETRACT"]) {
        const aboutFile = code === "D-SNAPSHOT-ID" || code === "D-WEB-ID";
        const results = this.#of("check.recorded", this.#project).filter(({ actor, data }) => data.code === code && actor.kind === "kernel" && "source" in data.target
          && (aboutFile ? data.target.snapshot === snapshot && [source, stored.data.source].includes(data.target.source) : data.target.source === source));
        if (results.length === 0 && optional.includes(code)) continue;
        needed.set(`${code} ${aboutFile ? snapshot : source}`, { source, code, result: code === "D-RETRACT" ? retraction(results) : results.at(-1) });
      }
    }
    return [...needed.values()];
  }

  #canonical(source: SourceId): SourceId {
    let at = source;
    for (const { data: { from, into } } of this.#of("source.merged", this.#project)) if (from === at) at = into;
    return at;
  }

  /** The snapshots behind a version, each as it was filed when its text was cut into fragments: the file may be filed again later, as another work. */
  #evidence(version: Version): { stored: Of<"snapshot.stored"> }[] {
    return version.data.evidence.map(({ fragment }) => {
      const table = this.#of("fragments.segmented", this.#project).find(({ data }) => data.fragments.some(({ id }) => id === fragment));
      const stored = this.#of("snapshot.stored", this.#project).filter(({ seq, data }) => table && seq < table.seq && data.content.sha256 === table.data.snapshot).at(-1);
      if (!stored) throw new Error(`no snapshot for the fragment ${fragment}`);
      return { stored };
    });
  }

  /** The policy decides whether an abstract can support a paraphrase; metadata never can. */
  #supportable(version: Version): boolean {
    const policy = this.#of("policy.recorded").find(({ data }) => data.hash === this.#session.data.policy);
    if (!policy) throw new Error("the policy of the session is not recorded");
    const levels = this.#evidence(version).map(({ stored }) => stored.data.access);
    return !levels.includes("metadata") && (!levels.includes("abstract") || policy.data.policy.support.allow_abstract_support);
  }

  /** Verdicts given while the auditor of this session audited this document, and the end of the last audit that was completed. */
  #audits(): { answers: Check[]; completed: number } {
    const { roles, prompts } = this.#session.data;
    const answers = new Set<Check>();
    let completed = -1;
    for (const started of this.#of("audit.started")) {
      if (started.data.document !== this.#document || started.data.prompt !== prompts.auditor?.sha256 || !sameVerifier(started.data.auditor, roles.auditor)) continue;
      const ended = this.#of("audit.completed").find(({ data }) => data.audit === started.data.audit);
      if (ended?.data.outcome === "completed") completed = Math.max(completed, ended.seq);
      for (const check of this.#of("check.recorded")) {
        if (check.data.code !== "M-SUPPORT-AUDIT" || check.seq < started.seq || check.seq > (ended?.seq ?? Infinity)) continue;
        if (check.actor.kind === "tool" || (check.actor.kind === "model" && check.actor.role === "auditor")) answers.add(check);
      }
    }
    return { answers: [...answers].sort((a, b) => a.seq - b.seq), completed };
  }

  /** The verdict of the auditor that counts now. */
  #audited(version: Version): Check | undefined {
    if (this.#session.data.roles.auditor.method === "none") return undefined;
    const { answers, completed } = this.#audits();
    // Silent: who is in office while nobody has given a verdict. Then it is whoever was asked last.
    const office = answers.filter((check) => !isTechnical(check)).at(-1) ?? answers.at(-1);
    // Whoever writes the same words on the same passages has asked nothing new, in whatever claim.
    const [asked, versions] = [this.#question(version), [...this.#claims.values()].flatMap((claim) => claim.versions)];
    const isAsked = ({ session, data: { target } }: Check) => session !== undefined && versions.some((other) => "claim" in target && other.data.claim === target.claim && other.data.version === target.version && this.#question(other) === asked);
    const result = office && first(answers.filter((check) => identity(check) === identity(office) && isAsked(check)));
    return result?.data.verdict === "pass" && completed < result.seq ? undefined : result;
  }

  /** What a judge is asked about a version: its words, with inserted values and without the marks of citations, and the texts under it. */
  #question({ data }: Version): string {
    const words = data.ir.map((node) => (node.t === "text" ? node.s : node.t === "value" || node.t === "quote" ? data.evidence.find(({ id }) => id === node.evidence)!.quote : "")).join("");
    const tables = this.#of("fragments.segmented", this.#project).flatMap((table) => table.data.fragments);
    const texts = data.evidence.map(({ fragment }) => tables.find(({ id }) => id === fragment)!.exactHash);
    return JSON.stringify([data.kind, words.replaceAll(/\s+/g, " ").replaceAll(/ (?=[.,;:](?: |$))/g, "").trim(), [...new Set(texts)].sort()]);
  }

  // ---- people and premises

  /** The last decision of a person on exactly this version, overrides aside. */
  #decision(version: Version): EventData<"human.decided"> | undefined {
    return this.#of("human.decided").filter(({ actor, data }) => actor.kind === "human" && data.decision !== "override" && "on" in data && data.on === version.hash).at(-1)?.data;
  }

  /** An override lifts one result of one check of one source, and only while it is the one the person saw. */
  #lifted(version: Version, { source, code, result }: { source: SourceId; code: string; result: Check | undefined }): boolean {
    return result !== undefined && this.#of("human.decided").some(({ actor, data }) => actor.kind === "human" && data.decision === "override" && data.on === version.hash
      && data.check === code && data.source === source && data.observed.verdict === result.data.verdict && (data.observed.reason ?? "") === reasonOf(result));
  }

  /** Why an inference cannot stand on this premise at all. */
  #broken(inference: Version, premise: Ulid): string | undefined {
    const claim = this.#claims.get(premise);
    if (!claim || claim.state === "retracted") return "inactive_premise";
    if (claim.versions.at(-1)!.seq >= inference.seq) return "premise_revised";
    return this.#label(premise).label === "rejected" ? "premise_rejected" : undefined;
  }
}

const reasonOf = (check: Check | undefined): string => (check && "reason" in check.data ? check.data.reason : "");
const isTechnical = (check: Check): boolean => TECHNICAL.includes(reasonOf(check));

/** Of one verifier the first verdict counts; what failed for a technical reason was none, and another try may replace it. */
const first = (checks: readonly Check[]): Check | undefined => checks.find((check) => !isTechnical(check)) ?? checks.at(-1);

/** A recorded retraction stays in force until a registry says that it was reversed; otherwise the last answer counts. */
function retraction(results: readonly Check[]): Check | undefined {
  let counts: Check | undefined;
  for (const result of results) {
    const retracted = counts?.data.verdict === "fail" && ["retracted", "withdrawn"].includes(reasonOf(counts));
    const reversed = result.data.verdict === "pass" && result.data.reinstated === true;
    if (!retracted || reversed || result.data.verdict === "fail") counts = result;
  }
  return counts;
}

const flat = (value: object): string => JSON.stringify(Object.entries(value).filter(([, inner]) => inner !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)));
/** One verifier: its actor and its method without the call. */
const identity = ({ actor, data }: Check): string => flat(actor) + flat({ ...data.method, call: undefined });
/** The same auditor may be reached at another address. */
const sameVerifier = (a: object, b: object): boolean => flat({ ...a, endpoint: undefined }) === flat({ ...b, endpoint: undefined });
