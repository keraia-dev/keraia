// SPDX-License-Identifier: AGPL-3.0-only

// The gate of a release, as far as it follows from the ledger (docs/bundle-format.md, 8.1 to 8.6): one implementation for
// the server, which decides with it, and for the verifier, which repeats the decision.
//
// The gate of RELEASE calls this and adds only what needs the outside world: fresh answers of the registries, an audit,
// and the bytes in out/. It works in rounds:
//   1. Ask `releaseObligations`. For each `retraction_unchecked` ask the registries, never the cache, and record D-RETRACT
//      whatever they say, silence too. For `audit_missing` run an audit.
//   2. Record what `nextSample` gives, if anything.
//   3. Ask `releaseObligations` again and record the answer as `release.gated`. An empty list is `ready`. The gate itself
//      adds `build_not_deterministic`.
// What a person has accepted is not in the list, so no round asks for it again. `isAcceptable` says what they may accept.
//
// The set ACKNOWLEDGEABLE in packages/server/src/ports/obligations.ts lacks `retraction_unchecked`: with it, a release would be
// stuck as long as a registry is silent, although spec 10.5 leaves that to a person. Use `isAcceptable` in its place.

import type { Actor, ClaimRef, EventData, Flag, LedgerEvent, Obligation, Policy, Probability, ReleaseStatement, Sha256, SourceCheckCode, SourceId, Ulid } from "@keraia/schema";
import { type Projection, hashJson, jcs } from "../core/index.ts";
import { type ClaimRecord, type ClaimStatus, type ClaimVersion, DocumentView, type ReadText, auditorVerdicts, claimObligations, documentIr, documentState, glossaryTerms, isTechnical, labelClaims, labelledClaim, measuringProbes } from "../document/index.ts";
import { sourcesOf } from "../document/status.ts";
import { releaseRules } from "../project/index.ts";
import { doiOfSource } from "../registry/index.ts";
import { catchRate, clopperPearson } from "./statistics.ts";

/** A position of a ledger, seen from the head of a branch. */
export interface ReleaseInput {
  /** Folds a projection over everything before the position: `(p) => state.of(p)` in the server, `(p) => foldEvents(events, p)` in a verifier. */
  readonly of: <S extends object>(projection: Projection<S>) => Readonly<S>;
  readonly read: ReadText;
  /** Session at the head of the branch. */
  readonly branch: Ulid;
  readonly release: Ulid;
  /** Time by which ages are measured: that of the gate. */
  readonly at: string;
}

type Decision = LedgerEvent<"human.decided">;
type AuditEvent = LedgerEvent<"audit.started" | "audit.completed" | "probe.recorded" | "check.recorded">;

/** What a release needs from the ledger beyond the documents themselves. */
interface ReleaseFacts {
  /** Audits and what was answered in them. */
  audits: AuditEvent[];
  samples: LedgerEvent<"release.sampled">[];
  /** Of people, about an obligation. */
  decisions: Decision[];
  unsandboxed: LedgerEvent<"session.started">[];
  /** Texts that were taken out of a file without a sandbox, by copy and text, with the hash of their structure. */
  bareTexts: Map<string, Sha256>;
}
const textKey = (snapshot: Sha256, text: Sha256): string => `${snapshot} ${text}`;
const keep = ({ audits }: ReleaseFacts, event: AuditEvent): void => { audits.push(event); };
const releaseFacts: Projection<ReleaseFacts> = {
  init: () => ({ audits: [], samples: [], decisions: [], unsandboxed: [], bareTexts: new Map() }),
  on: {
    "audit.started": keep, "audit.completed": keep, "probe.recorded": keep,
    "check.recorded": (facts, event) => { if (event.data.code === "M-SUPPORT-AUDIT") keep(facts, event); },
    "release.sampled": ({ samples }, event) => { samples.push(event); },
    "human.decided": ({ decisions }, event) => { if (event.actor.kind === "human" && event.data.decision === "acknowledge") decisions.push(event); },
    "session.started": ({ unsandboxed }, event) => { if (!event.data.sandbox.active) unsandboxed.push(event); },
    "snapshot.extracted": ({ bareTexts }, { data }) => {
      if (data.outcome !== "ok") return;
      const key = textKey(data.snapshot, data.text.sha256);
      if (data.unsandboxed) bareTexts.set(key, data.structure.sha256);
      // The same text came out of the same file in a sandbox. Another result says nothing of this one.
      else if (bareTexts.get(key) === data.structure.sha256) bareTexts.delete(key);
    },
  },
};

interface Position {
  readonly view: DocumentView;
  readonly facts: Readonly<ReleaseFacts>;
  readonly labels: ReadonlyMap<Ulid, ClaimStatus>;
  /** The claims of the IR. */
  readonly claims: readonly ClaimStatus[];
}
function positionOf(input: ReleaseInput): Position {
  const view = new DocumentView(input.of(documentState), input.branch, input.read);
  const labels = labelClaims(view);
  return { view, facts: input.of(releaseFacts), labels, claims: [...labels.values()].filter(({ result }) => result.label !== "none") };
}

const refOf = ({ claim, version }: ClaimRef): ClaimRef => ({ claim, version });
const fragmentsOf = (view: DocumentView, { content }: ClaimVersion) => content.evidence.map(({ fragment }) => view.fragment(fragment));
/** Confirmed by the auditor and by nobody else. */
const isRelied = ({ result }: ClaimStatus): boolean => result.label === "verified" && result.by === "M";
const inForce = (view: DocumentView, version: ClaimVersion): Decision | undefined => view.decisionsOn(version).findLast(({ data }) => data.decision !== "override");

// ---- 8.3: obligations ----

/** What a person may accept instead of meeting it. That a registry was silent can be accepted, that nobody asked it cannot. */
export const isAcceptable = ({ code, reason }: Obligation, policy: Policy): boolean =>
  code === "weak_auditor" || code === "flag_unresolved" || (code === "retraction_unchecked" && reason !== undefined) || (code === "same_family_auditor" && !releaseRules(policy).forbidSameFamilyAuditor);

/** Everything that is neither met nor accepted. An empty list means `ready`. */
export function releaseObligations(input: ReleaseInput): Obligation[] {
  const position = positionOf(input);
  const open = findings(input, position).flatMap(({ obligation, decision }) => (decision ? [] : [obligation]));
  const missed = drawFrom(input, position, open);
  const unread = samplesOf(input, position).flatMap(({ data }) => data.claims).filter((ref) => !isReviewed(position, ref));
  return [...open, ...(missed ? [{ code: "sample_unreviewed" as const, count: missed.claims.length }] : []), ...unread.map((claim): Obligation => ({ code: "sample_unreviewed", claim }))];
}

/** The sessions behind `sandbox_missing`: those of the history whose commands ran without a sandbox. */
export const unsandboxedSessions = (input: ReleaseInput): Ulid[] => bareSessions(new DocumentView(input.of(documentState), input.branch, input.read), input.of(releaseFacts));
const bareSessions = (view: DocumentView, { unsandboxed }: Readonly<ReleaseFacts>): Ulid[] => unsandboxed.filter((event) => view.has(event)).map(({ session }) => session!);

/** The sources behind `sandbox_missing`: those whose text was read without a sandbox and that a statement rests on. */
export const unsandboxedSources = (view: DocumentView, claims: Iterable<ClaimStatus>, of: ReleaseInput["of"]): SourceId[] =>
  bareSources(view, of(releaseFacts), [...claims].filter((status) => status.result.label !== "none" && isVouchedFor(status)));
const bareSources = (view: DocumentView, { bareTexts }: Readonly<ReleaseFacts>, claims: readonly ClaimStatus[]): SourceId[] =>
  [...new Set(claims.flatMap(({ version }) => fragmentsOf(view, version).flatMap((found): SourceId[] => (found && bareTexts.has(textKey(found.snapshot, found.text)) ? [found.source] : []))))];
/** Whoever keeps a statement as unverified has said that nothing vouches for it, so its flags and sources ask for no second word. */
const isVouchedFor = ({ result }: ClaimStatus): boolean => result.label !== "rejected" && result.label !== "accepted_unverified";

/** `decision` is the hash of the `human.decided` that accepts the obligation. */
interface Finding { obligation: Obligation; decision?: Sha256 }

const BLOCKING_FLAGS: ReadonlySet<Flag> = new Set<Flag>(["concern", "other_version_retracted", "hidden_text"]);

/** All conditions but the sample, which can only be drawn when these are known. */
function findings({ release, at }: ReleaseInput, { view, facts, claims }: Position): Finding[] {
  const { policy } = view;
  const { signPlan } = releaseRules(policy);
  const kept = claims.filter(({ result }) => result.label !== "rejected");
  const doubted = claims.filter(isVouchedFor);
  const list: Obligation[] = claimObligations(view, claims);
  if (kept.every(({ version }) => version.slot === "heading")) list.push({ code: "document_empty" });

  if (signPlan && !view.planSignature) list.push({ code: "unsigned_plan", ...(view.plan !== undefined && { plan: view.plan }) });

  const verdictOn = auditorVerdicts(view);
  const unjudged = view.auditor.method === "none" ? [] : kept.filter(({ version }) => {
    if (version.content.kind !== "paraphrase" || isPoor(view, version)) return false;
    const given = verdictOn(version);
    return !given?.settled || isTechnical(given.event);
  });
  if (unjudged.length > 0) list.push({ code: "audit_missing", count: unjudged.length });

  const relied = claims.filter(isRelied);
  if (relied.length > 0) {
    const { caught, total } = catchRate(facts.audits, view);
    if (isBelow(caught, total, policy.probes.min_catch_rate)) list.push({ code: "weak_auditor", probes: { caught, total } });
  }
  const colleagues = view.colleagues();
  const kin = relied.filter(({ claim, version }) => isKin(verdictOn(version)!.event.actor, claim, colleagues));
  if (kin.length > 0) list.push({ code: "same_family_auditor", count: kin.length });

  for (const { version, flags } of doubted) for (const flag of flags) if (BLOCKING_FLAGS.has(flag)) list.push({ code: "flag_unresolved", claim: refOf(version), flag });
  const unchecked = retractionsUnchecked(view, kept, at);
  const silent = new Set(unchecked.map(({ source }) => source));
  for (const { version } of doubted) {
    const found = fragmentsOf(view, version);
    for (const [i, { checks, overrides }] of sourcesOf(view, version).entries()) {
      const source = found[i]?.source;
      for (const [check, result] of Object.entries(checks) as [SourceCheckCode, (typeof checks)[SourceCheckCode]][]) {
        if (source === undefined || result?.verdict !== "inconclusive" || overrides.includes(check) || (check === "D-RETRACT" && silent.has(source))) continue;
        list.push({ code: "check_inconclusive", source, check, ...(result.reason && { reason: result.reason }) });
      }
    }
  }
  list.push(...unchecked);

  const bare = bareSessions(view, facts).length;
  if (bare > 0) list.push({ code: "sandbox_missing", count: bare });
  for (const source of bareSources(view, facts, doubted)) list.push({ code: "sandbox_missing", source });

  const accepted = new Map(facts.decisions.flatMap((event): [Sha256, Sha256][] => (event.data.decision === "acknowledge" && event.data.release === release && view.has(event) ? [[hashJson(event.data.obligation), event.hash]] : [])));
  return [...new Map(list.map((obligation) => [hashJson(obligation), obligation]))].map(([hash, obligation]) => {
    const decision = isAcceptable(obligation, policy) ? accepted.get(hash) : undefined;
    return { obligation, ...(decision && { decision }) };
  });
}

/** So little of a source was read that no verdict would count (`label@1`), so nobody asks the auditor. */
const isPoor = (view: DocumentView, version: ClaimVersion): boolean =>
  fragmentsOf(view, version).some((found) => found?.facts.access !== "full_text" && !(found?.facts.access === "abstract" && view.policy.support.allow_abstract_support));

/** Whether a share misses a limit, compared exactly. Without a probe nobody knows the share, so it misses every limit. */
function isBelow(caught: number, total: number, limit: Probability): boolean {
  const [whole, fraction = ""] = limit.split(".") as [string, string?];
  return total === 0 || BigInt(caught) * 10n ** BigInt(fraction.length) < BigInt(whole + fraction) * BigInt(total);
}

const UNKNOWN = "unknown";
/**
 * Whether the auditor may share the blind spots of a model that had a hand in this claim: it is of the same family, or one
 * of the two families is not known. A correction leaves most of a sentence as it was, so every version counts. So does
 * every colleague that was asked: nobody can tell which sentences it has had an influence on.
 */
const isKin = (auditor: Actor, { versions }: ClaimRecord, colleagues: ReadonlySet<string>): boolean => {
  const families = [...versions.flatMap(({ author }) => (author.kind === "human" ? [] : [author.kind === "model" ? author.family : UNKNOWN])), ...colleagues];
  return auditor.kind === "model" && families.some((family) => family === auditor.family || family === UNKNOWN || auditor.family === UNKNOWN);
};

const DAY = 24 * 3_600_000;
/** These say that a registry gave no answer. Any other reason is one. */
const SILENCE: ReadonlySet<string> = new Set(["offline", "timeout", "registry_unavailable", "text_unavailable"]);

/** Cited works with a DOI or an arXiv ID for which no registry has said within a day, and under all names they have now, whether they were retracted. */
function retractionsUnchecked(view: DocumentView, claims: readonly ClaimStatus[], at: string): Obligation[] {
  const cited = new Set(claims.flatMap(({ version }) => fragmentsOf(view, version).flatMap((found): SourceId[] => (found ? [found.source] : []))));
  // A cached answer keeps the time at which it was given, so a check recorded a moment ago may be weeks old. A time in the future proves nothing either.
  const isFresh = (then: string) => Math.abs(Date.parse(at) - Date.parse(then)) <= DAY;
  return [...cited].filter((source) => [source, ...(view.state.sources.get(source)?.aliases ?? [])].some((id) => doiOfSource(id) !== undefined)).flatMap((source): Obligation[] => {
    const answers = (view.state.checks.get(source) ?? []).filter(({ seq, ts, actor, data }) => actor.kind === "kernel" && data.code === "D-RETRACT" && seq > (view.state.named.get(source) ?? -1) && isFresh(ts) && (data.responses ?? []).every((response) => isFresh(response.fetch.at)));
    const reasons = answers.map(({ data }) => ("reason" in data ? data.reason : undefined));
    const last = reasons.at(-1);
    return reasons.some((reason) => reason === undefined || !SILENCE.has(reason)) ? [] : [{ code: "retraction_unchecked", source, check: "D-RETRACT", ...(last && { reason: last }) }];
  });
}

// ---- 8.6: the sample ----

const samplesOf = ({ release }: ReleaseInput, { view, facts }: Position) => facts.samples.filter((event) => event.data.release === release && view.has(event));

/** The draw that has to follow at this position, or `null`. */
export function nextSample(input: ReleaseInput): EventData<"release.sampled"> | null {
  const position = positionOf(input);
  return drawFrom(input, position, findings(input, position).flatMap(({ obligation, decision }) => (decision ? [] : [obligation])));
}

function drawFrom(input: ReleaseInput, position: Position, open: readonly Obligation[]): EventData<"release.sampled"> | null {
  const { view, labels } = position;
  // The first draw sets the share for all later ones. From the few statements that are ready while an answer is missing it could be everything.
  if (open.some(({ code }) => code === "audit_missing" || code === "retraction_unchecked")) return null;
  const earlier = samplesOf(input, position).map(({ data }) => data);
  const known = new Set(earlier.flatMap(({ population }) => population.map((ref) => jcs(ref))));
  const ir = documentIr(view);
  const population = ir.sections.flatMap(({ heading, paragraphs }) => [heading, ...paragraphs.flatMap(({ claims }) => claims)]).filter((ref) => isRelied(labels.get(ref.claim)!) && !known.has(jcs(ref)));
  if (population.length === 0) return null;
  // Nobody can choose the seed without another audit, which leaves a trace.
  const audit = [...view.state.auditEnds.values()].findLast((end) => view.has(end) && view.state.audits.some((start) => start.data.audit === end.data.audit && start.data.document === view.document && view.has(start)))!;
  const seed = hashJson([audit.hash, hashJson(ir)]);
  const [first] = earlier;
  const size = first ? Math.ceil((population.length * first.claims.length) / first.population.length) : releaseRules(view.policy).sampleSize;
  return { release: input.release, seed, population, claims: drawSample(seed, population, Math.max(1, size)) };
}

/** `sample@1`: the claims with the smallest keys, in the order of the population. */
export function drawSample(seed: Sha256, population: readonly ClaimRef[], size: number): ClaimRef[] {
  const keys = population.map((ref) => ({ ref, key: hashJson([seed, ref.claim, ref.version]) })).sort((a, b) => (a.key < b.key ? -1 : 1));
  const drawn = new Set(keys.slice(0, size).map(({ ref }) => ref));
  return population.filter((ref) => drawn.has(ref));
}

/** Whether a person has decided on what was drawn, or it is no longer in the document. */
function isReviewed({ view, labels }: Position, ref: ClaimRef): boolean {
  const claim = view.claims.get(ref.claim);
  const drawn = claim?.versions.find(({ version }) => version === ref.version);
  return drawn !== undefined && (claim!.current !== drawn || labels.get(ref.claim)!.result.label === "none" || inForce(view, drawn) !== undefined);
}

// ---- 8.4: the statement ----

/** What a person takes responsibility for by signing: what no source vouches for, and every decision that changed a label or removed an obligation. */
export function releaseStatement(input: ReleaseInput): ReleaseStatement {
  const position = positionOf(input);
  const { view, labels, claims } = position;
  const withLabel = (label: string) => claims.filter(({ result }) => result.label === label);
  const signatures = claims.flatMap(({ version }) => {
    const last = inForce(view, version);
    return last?.data.decision === "sign" ? [{ ...refOf(version), decision: last.hash, ...("against" in last.data && { against: last.data.against, reason: last.data.reason }), ...("origins" in last.data && { origins: last.data.origins }) }] : [];
  });
  const pages = claims.flatMap(({ version }) => fragmentsOf(view, version)).flatMap((found) => (found?.source.startsWith("url:") ? [{ source: found.source, url: found.facts.finalUrl ?? found.facts.url ?? found.source.slice(4), fetchedAt: found.facts.fetchedAt }] : []));
  // Without that rule it was needed only if no person had confirmed a plan with the title of the document.
  const plan = releaseRules(view.policy).signPlan ? view.planSignature : view.titleRead?.type === "human.decided" ? view.titleRead : undefined;
  return {
    authorial: withLabel("authorial").map(({ version }) => refOf(version)),
    acceptedUnverified: withLabel("accepted_unverified").map(({ version }) => refOf(version)),
    signed: signatures.filter((entry) => !("against" in entry)),
    signedAgainstAuditor: signatures.flatMap((entry) => ("against" in entry ? [{ ...entry, against: entry.against!, reason: entry.reason! }] : [])),
    overrides: claims.flatMap(({ version }) => liftingOverrides(view, version)),
    acknowledged: findings(input, position).flatMap(({ obligation, decision }) => (decision ? [{ obligation, decision }] : [])),
    rejected: withLabel("rejected").map(labelledClaim),
    retracted: [...labels.values()].flatMap(({ version, result }) => {
      const last = result.label === "none" ? inForce(view, version) : undefined;
      return last?.data.decision === "retract" ? [{ ...refOf(version), decision: last.hash }] : [];
    }),
    webSources: [...new Map(pages.map((page) => [jcs(page), page])).values()],
    glossaryTerms: glossaryTerms(view, claims.map(({ version }) => version)),
    ...(plan && { signedPlan: plan.hash }),
  };
}

/** The overrides that answer the result of a check as it is now. */
function liftingOverrides(view: DocumentView, version: ClaimVersion): Sha256[] {
  const found = fragmentsOf(view, version);
  const results = sourcesOf(view, version).map(({ checks }, i) => ({ source: found[i]?.source, checks }));
  return view.decisionsOn(version).flatMap(({ hash, data }) =>
    (data.decision === "override" && results.some(({ source, checks }) => source === data.source && checks[data.check]?.verdict === data.observed.verdict && checks[data.check]?.reason === data.observed.reason) ? [hash] : []));
}

// ---- 8.1: audits ----

/**
 * How an audit ended, from what the ledger has of it, also when the process died before it could say so (AUDIT-12). It is
 * complete if every claim has a verdict and every planned probe an answer; otherwise no pass of it counts.
 */
export function auditResult(input: Pick<ReleaseInput, "of">, audit: Ulid): EventData<"audit.completed"> {
  const { audits } = input.of(releaseFacts);
  const start = audits.findIndex((event) => event.type === "audit.started" && event.data.audit === audit);
  if (start < 0) throw new RangeError(`audit ${audit} is not in the ledger`);
  const planned = (audits[start] as LedgerEvent<"audit.started">).data;
  const asked = new Set(planned.claims.map((ref) => jcs(ref)));
  const checks = new Map<string, LedgerEvent<"check.recorded">>();
  /** Every planned question with a known answer, the honest ones included. */
  const probes: LedgerEvent<"probe.recorded">[] = [];
  for (const event of audits.slice(start + 1)) {
    if (event.type === "audit.completed" && event.data.audit === audit) break;
    if (event.type === "probe.recorded" && event.data.audit === audit && event.data.kind !== "opposite") probes.push(event);
    // A second result on a claim takes the place of the first. It is not one on another claim.
    if (event.type === "check.recorded" && asked.has(jcs(event.data.target))) checks.set(jcs(event.data.target), event);
  }
  const verdicts = { pass: 0, fail: 0, inconclusive: 0 };
  const gap = { checkerPassed: 0, auditorFailed: 0 };
  for (const { session, data } of checks.values()) {
    verdicts[data.verdict]++;
    const view = session && new DocumentView(input.of(documentState), session, () => undefined);
    if (!view || !view.checksOf(data.target as ClaimRef, "M-SUPPORT-CHECK").some((check) => check.data.verdict === "pass")) continue;
    gap.checkerPassed++;
    if (data.verdict === "fail") gap.auditorFailed++;
  }
  const share = (of: typeof probes) => ({ total: of.length, failed: of.filter(({ data }) => data.verdict === "fail").length });
  const [{ total, failed: caught }, controls] = [share(measuringProbes(probes, [...checks.values()])), share(probes.filter(({ data }) => data.control))];
  return {
    audit, outcome: checks.size === asked.size && probes.length >= planned.probes ? "completed" : "aborted", verdicts,
    probes: { total, caught, ...clopperPearson(caught, total) }, ...(controls.total > 0 && { controls }), gap,
  };
}
