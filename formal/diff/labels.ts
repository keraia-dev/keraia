// SPDX-License-Identifier: AGPL-3.0-only

// Labels: `packages/kernel/src/document/{label,status,view}.ts` against `Keraia/Model/Label.lean`.
//
// In `document.labels` everything goes through events. The model gets every result that somebody had a right to record, in
// order, and decides which of them count. Next to these the generator puts events that must not change anything, and the
// kernel has to find out which they are.

import type { AccessLevel, CheckCode, ClaimKind, Policy, SourceCheckCode, Ulid } from "../../packages/schema/src/index.ts";
import { foldEvents } from "../../packages/kernel/src/core/index.ts";
import { type LabelInput, type Labelled, type Outcome, REQUIRED_CHECKS, type SourceInput, label, requiredSourceChecks } from "../../packages/kernel/src/document/label.ts";
import { documentState } from "../../packages/kernel/src/document/state.ts";
import { labelClaims } from "../../packages/kernel/src/document/status.ts";
import { DocumentView } from "../../packages/kernel/src/document/view.ts";
import { type Operation, type Random, kernelOf, withKernel } from "./harness.ts";
import { AUDITOR, DOCUMENT, type Data, KERNEL, Log, PERSON, WRITER } from "./log.ts";

const KINDS: readonly ClaimKind[] = ["quote", "paraphrase", "absence", "inference", "authorial"];
const PASS: Outcome = { verdict: "pass" };
const otherOutcome = (random: Random): Outcome => ({ verdict: random.pick(["fail", "inconclusive"]), reason: random.pick(["not_found", "retracted", "offline", "timeout", "number_missing"]) });

function sourceInput(random: Random): SourceInput {
  const web = random.next() < 0.15;
  const registry = !web && random.next() < 0.15;
  const checks = Object.fromEntries(requiredSourceChecks({ web, registry }).flatMap((code) => (random.next() < 0.03 ? [] : [[code, random.next() < 0.9 ? PASS : otherOutcome(random)]])));
  const overrides = (Object.keys(checks) as SourceCheckCode[]).filter((code) => checks[code] !== PASS && random.next() < 0.4);
  return { access: random.pick<AccessLevel>(["full_text", "full_text", "full_text", "full_text", "abstract", "metadata"]), web, registry, checks, overrides };
}

/** Mostly good inputs with one or two things wrong, so that every branch is reached from its edge. */
function labelInput(random: Random, kind = random.pick(KINDS)): LabelInput {
  const cites = kind === "quote" || kind === "paraphrase";
  const odd = random.next() < 0.3;
  const checks = Object.fromEntries(REQUIRED_CHECKS[kind].flatMap((code) => (odd && random.next() < 0.06 ? [] : [[code, odd && random.next() < 0.08 ? otherOutcome(random) : PASS]])));
  const auditorVerdict: Outcome | null = random.next() < 0.3 ? null : random.next() < 0.7 ? PASS : { verdict: random.pick(["fail", "inconclusive"]), reason: random.pick(["not_supported", "cannot_determine"]) };
  return {
    kind, retracted: random.next() < 0.03, checks,
    sources: cites ? Array.from({ length: random.pick([0, 1, 1, 1, 1, 2, 2]) }, () => sourceInput(random)) : [],
    premises: kind !== "inference" ? [] : Array.from({ length: random.pick([0, 1, 1, 2, 2, 3]) }, () => (random.next() < 0.8 ? "verified" : random.pick(["rejected", "unverified", "accepted_unverified", "authorial", "pending", "retracted", "revised"] as const))),
    decision: random.pick([null, null, "sign", "sign", "accept_unverified", random.next() < 0.3 ? "reject" : null]), auditor: random.pick(["required", "none"]), auditorVerdict, allowAbstract: random.next() < 0.5,
  };
}

// ---- a whole document ----

/** Who said it, where, and about what. Without a session the event names none. */
interface Way { actor?: Data; session?: string | undefined; about?: Data }
/** The document is seen from s1, which continues s0. s9 is another branch. */
const HERE = ["s0", "s1"] as const;
const ELSEWHERE: Way = { session: "s9" };
const NOWHERE: Way = { session: undefined };

/** Ways to say something so that it does not count, by what is said. */
const UNHEARD = {
  check: [{ actor: WRITER }, { actor: PERSON }, ELSEWHERE, NOWHERE, { about: { version: 7 } }],
  verdict: [{ actor: WRITER }, { actor: KERNEL }, { actor: PERSON }, ELSEWHERE, NOWHERE, { about: { version: 7 } }],
  /** Audits that are not those of the auditor of this session: another auditor, prompt, document or branch. */
  audit: [{ about: { auditor: { method: "llm", provider: "faux", model: "another", family: "f" } } }, { about: { prompt: "another prompt" } }, { about: { document: "another" } }, ELSEWHERE],
  decision: [{ actor: WRITER }, { actor: AUDITOR }, ELSEWHERE, { about: { on: "another hash" } }, { about: { version: 7 } }],
  source: [{ actor: WRITER }, { actor: PERSON }, { about: { source: "doi:10.1000/another" } }],
} as const satisfies Record<string, readonly Way[]>;

/** One recorded result, as the model reads it. */
interface Said extends Outcome { code: CheckCode; reinstated: boolean; oldGlossary: boolean; otherPolicy: boolean }
/** What is recorded of it. */
interface Recorded extends Outcome { reinstated?: true }
/** One answer of the auditor. */
interface Answer extends Outcome { check: string; settled: boolean }
const contrary = (outcome: Outcome | undefined): Outcome => (outcome?.verdict === "pass" ? { verdict: "fail", reason: "not_found" } : PASS);
/** Whoever was asked could not answer. */
const failure = (random: Random): Outcome => ({ verdict: "inconclusive", reason: random.pick(["offline", "timeout", "worker_unavailable", "checker_error", "malformed_output", "provider_refusal", "provider_error", "model_mismatch"]) });
const RETRACTIONS: readonly Recorded[] = [{ verdict: "fail", reason: "retracted" }, { verdict: "fail", reason: "withdrawn" }];

/** Source checks are repeated, and every result is recorded. */
function repeated(random: Random, code: CheckCode, last: Outcome): Recorded[] {
  if (random.next() < 0.85) return [last];
  if (code !== "D-RETRACT") return [contrary(last), last];
  const next = () => random.pick([...RETRACTIONS, PASS, PASS, { ...PASS, reinstated: true as const }, { verdict: "inconclusive" as const, reason: "offline" as const }]);
  return [random.pick(RETRACTIONS), next(), ...(random.next() < 0.5 ? [next()] : [])];
}

/** What is known about a source that the ledger does not have. */
const NOTHING = { access: "metadata", web: false, registry: false, results: [], overrides: [] };

/** A document whose claims rest on each other. Labels go through the events: checks, decisions, retractions, merged sources and later versions. */
function documentCase(random: Random) {
  const log = new Log();
  const rarely = () => random.next() < 0.1;
  const allowAbstract = random.next() < 0.5;
  const policy = (allow: boolean) => ({ support: { allow_abstract_support: allow }, numbers: { glossary: [] } }) as unknown as Policy;
  log.add("policy.recorded", { hash: "policy", policy: policy(allowAbstract) });
  log.add("policy.recorded", { hash: "other policy", policy: policy(!allowAbstract) });
  const policies = { s0: random.next() < 0.15 ? "other policy" : "policy", s1: "policy", s9: "policy" };
  const judge = random.pick([AUDITOR, AUDITOR, { kind: "tool", name: "minicheck", version: "1" }]);
  const auditor = random.pick([{ method: "llm", provider: "faux", model: "judge", family: "f" }, { method: "llm", provider: "faux", model: "judge", family: "f" }, { method: "minicheck" }, { method: "none" }]);
  for (const [session, continues] of [["s0"], ["s1", { session: "s0", seq: 1e6 }], ["s9", { session: "s0", seq: 2 }]] as const) {
    log.add("session.started", { document: DOCUMENT, policy: policies[session], ...(continues && { continues }), roles: { auditor: { ...auditor, endpoint: "one" } }, prompts: { auditor: { sha256: "prompt" } } }, undefined, session);
  }

  const count = random.int(2, 6);
  const ids = Array.from({ length: count }, (_, i) => `c${i}`);
  const inputs = ids.map((_, i) => labelInput(random, random.pick(i > 0 && random.next() < 0.5 ? ["inference"] : [...KINDS, "paraphrase", "paraphrase"])));
  // Mostly earlier claims, sometimes later or unknown ones: the kernel has to notice.
  const premises = inputs.map(({ kind }, i) => (kind !== "inference" ? [] : Array.from({ length: random.pick([1, 1, 2]) }, () => (random.next() < 0.9 ? ids[random.int(0, Math.max(0, i - 1))]! : random.pick([...ids, "c9"])))));

  const say = (type: string, data: Data, actor: Data, { about, ...way }: Way = {}) => log.add(type, { ...data, ...about }, undefined, "session" in way ? way.session : random.pick(HERE), way.actor ?? actor);
  const check = (code: CheckCode, target: Data, { verdict, reason, reinstated }: Recorded, actor: Data, { about, ...way }: Way = {}, method?: Data) =>
    say("check.recorded", { check: `check${log.pairs.length}`, target: { ...target, ...about }, code, verdict, ...(reason && { reason }), ...(reinstated && { reinstated }), ...(method && { method }), flags: [], inputs: [] }, actor, way);
  /** Records these results, and sometimes one next to them that nobody has to hear. */
  const record = (code: CheckCode, target: () => Data, outcomes: readonly Recorded[], actor: Data, unheard: readonly Way[], place: Way = {}): Said[] => {
    const recorded = outcomes.map((outcome) => check(code, target(), outcome, actor, place));
    if (rarely()) check(code, target(), contrary(outcomes.at(-1)), actor, { ...place, ...random.pick(unheard) });
    return outcomes.map(({ verdict, reason, reinstated = false }, i) => ({ code, verdict, ...(reason && { reason }), reinstated, oldGlossary: false, otherPolicy: recorded[i]!.session === "s0" && policies.s0 !== policies.s1 }));
  };

  /** What the auditor said in its own audits, by claim. A pass counts once one of them has come to its end behind it. */
  const answers = ids.map((): Answer[] => []);
  let audits = 0;
  /** Runs `during` within an audit, which mostly comes to its end. */
  const audit = (during: () => void, way: Way = {}) => {
    const own = way.about === undefined && !("session" in way);
    const [name, outcome] = [`audit${audits++}`, random.pick(["completed", "completed", "completed", "completed", "aborted", null])];
    say("audit.started", { audit: name, document: DOCUMENT, auditor: { ...auditor, endpoint: "two" }, prompt: "prompt" }, KERNEL, way);
    during();
    if (outcome) say("audit.completed", { audit: name, outcome }, KERNEL, "session" in way ? { session: way.session } : {});
    if (own && outcome === "completed") for (const answer of answers.flat()) answer.settled = true;
  };

  const broken = random.next() < 0.05;
  const verdicts = inputs.map(({ auditorVerdict }) => {
    if (!auditorVerdict) return [];
    if (broken || random.next() < 0.03) return [failure(random)];
    return [...(rarely() ? [failure(random)] : []), auditorVerdict, ...(rarely() ? [random.pick([PASS, contrary(auditorVerdict), failure(random)])] : [])];
  });
  /** Another model that was asked in the name of the auditor. The last one to say something is in office, and a failure for a technical reason says nothing. */
  const other: { actor: Data; method?: Data } = random.pick([{ actor: { ...judge, version: "0" } }, { actor: { ...judge, family: "older" } }, { actor: judge, method: { prompt: "older" } }]);
  const answered = inputs.some(({ auditorVerdict }, i) => auditorVerdict !== null && verdicts[i]!.includes(auditorVerdict));

  const sourceOf = (i: number, n: number) => `doi:10.1000/${i}.${n}`;
  const merged = new Set<string>();
  /** The work itself; `sourceOf` may be a preprint of it. */
  const workOf = (i: number, n: number) => (merged.has(sourceOf(i, n)) ? `${sourceOf(i, n)}.published` : sourceOf(i, n));
  const write = (i: number, version: number, way: Way = {}) => {
    const { kind, sources } = inputs[i]!;
    const evidence = sources.map((_, n) => ({ id: `ev${i}-${n}`, fragment: `f${i}-${n}`, relation: "supportedBy" }));
    const common = { claim: ids[i], version, kind, cm: "", ir: [{ t: "text", s: `Statement ${i}, wording ${version}.` }], evidence, ...(premises[i]!.length > 0 && { premises: premises[i] }), line: "" };
    return version === 1 ? say("claim.asserted", { ...common, document: DOCUMENT, section: "a", slot: "body", paragraph: 0, ord: i }, WRITER, way) : say("claim.revised", { ...common, postAudit: false }, WRITER, way);
  };
  const examine = (i: number, version: number) => REQUIRED_CHECKS[inputs[i]!.kind].flatMap((code) => {
    const outcome = inputs[i]!.checks[code];
    return record(code, () => ({ claim: ids[i], version }), outcome ? [...(rarely() ? [contrary(outcome)] : []), outcome] : [], KERNEL, UNHEARD.check);
  });
  const assert = (i: number, version: number) => {
    const { seq, hash } = write(i, version);
    return { seq, hash, version, checks: examine(i, version) };
  };

  const said = inputs.map(({ sources }, i) => sources.map(({ access, web, registry, checks }, n): Said[] | null => {
    const [source, snapshot] = [sourceOf(i, n), `snapshot${i}-${n}`];
    if (random.next() < 0.03) return null;
    if (rarely()) { merged.add(source); log.add("source.merged", { from: source, into: workOf(i, n), reason: "published_version", responses: [] }); }
    log.add("snapshot.stored", { content: { sha256: snapshot }, source, origin: web ? "web" : registry ? "registry:metadata" : "oa:test", access });
    log.add("fragments.segmented", { snapshot, text: "text", selectors: {}, fragments: [{ id: `f${i}-${n}`, start: 0, end: 1, flags: [], exactHash: `f${i}-${n}` }] });
    const codes: readonly SourceCheckCode[] = [...requiredSourceChecks({ web, registry }), ...(registry && random.next() < 0.3 ? (["D-SNAPSHOT-ID"] as const) : [])];
    return codes.flatMap((code) => {
      // What a file is, is said of the file, which may still be filed under the preprint. The rest is said of the work.
      const ofFile = code === "D-SNAPSHOT-ID" || code === "D-WEB-ID";
      const target = () => ({ source: ofFile && random.next() < 0.5 ? source : workOf(i, n), snapshot });
      const strays: readonly Way[] = [...UNHEARD.source, ...(ofFile ? [{ about: { snapshot: "another file" } }] : merged.has(source) ? [{ about: { source } }] : [])];
      const last = checks[code] ?? (registry && code === "D-SNAPSHOT-ID" ? random.pick([PASS, otherOutcome(random)]) : undefined);
      return record(code, target, last ? repeated(random, code, last) : [], KERNEL, strays, random.next() < 0.5 ? NOWHERE : {});
    });
  }));
  const current = ids.map((_, i) => assert(i, 1));
  // A second version takes the place of the first, and everything said about the first is gone.
  ids.forEach((_, i) => {
    if (random.next() < 0.05) write(i, 2, ELSEWHERE);
    if (random.next() < 0.08) current[i] = assert(i, 2);
  });
  // A result that was computed with another glossary counts as missing. There is one glossary for the whole project, and only people change it.
  if (rarely()) say("glossary.updated", { added: ["GPT-4"], removed: [] }, WRITER);
  for (let changes = rarely() ? random.pick([1, 2]) : 0; changes > 0; changes--) {
    say("glossary.updated", { added: ["GPT-4"], removed: [] }, PERSON, random.pick([{}, NOWHERE, ELSEWHERE]));
    for (const [i, { version, checks }] of current.entries()) {
      for (const result of checks) result.oldGlossary = true;
      if (random.next() < 0.8) checks.push(...examine(i, version));
    }
  }

  const all = [...ids.keys()];
  const versionOf = (i: number) => ({ claim: ids[i], version: current[i]!.version });
  // What nobody said in an audit of this auditor does not count, and neither does what another one said in it before.
  if (rarely()) for (const i of all) check("M-SUPPORT-AUDIT", versionOf(i), random.pick([PASS, contrary(PASS)]), judge);
  if (random.next() < 0.2) audit(() => { for (const i of all) check("M-SUPPORT-AUDIT", versionOf(i), random.pick([PASS, contrary(PASS)]), judge); }, random.pick(UNHEARD.audit));
  const askOther = (outcome: () => Outcome) => audit(() => { for (const i of all) if (random.next() < 0.5) check("M-SUPPORT-AUDIT", versionOf(i), outcome(), other.actor, {}, other.method); });
  if (answered && random.next() < 0.3) askOther(() => random.pick([PASS, contrary(PASS)]));
  const answer = (i: number) => {
    for (const { verdict, reason } of verdicts[i]!) {
      const { data } = check("M-SUPPORT-AUDIT", versionOf(i), { verdict, ...(reason && { reason }) }, judge);
      answers[i]!.push({ check: (data as Data)["check"] as string, verdict, ...(reason && { reason }), settled: false });
    }
    if (random.next() < 0.25) check("M-SUPPORT-AUDIT", versionOf(i), contrary(verdicts[i]!.at(-1)), judge, random.pick(UNHEARD.verdict));
  };
  const half = random.int(0, all.length);
  for (const part of [all.slice(0, half), all.slice(half)]) if (part.length > 0) audit(() => part.forEach(answer));
  if (answered && rarely()) askOther(() => failure(random));
  if (rarely()) audit(() => {}, random.pick([{}, ...UNHEARD.audit]));

  const claims = inputs.map(({ kind, sources, decision, retracted }, i) => {
    const { seq, hash, version, checks } = current[i]!;
    const about = versionOf(i);
    const decide = (what: string, way?: Way, more: Data = {}) => say("human.decided", { ...about, on: hash, decision: what, ...more }, PERSON, way);
    // A decision to lift a check answers the result that the person saw. It can come before or after what the same person says about the claim.
    const lift = () => sources.map((_, n) => (said[i]![n] ?? []).flatMap(({ code, verdict, reason }) => {
      if (random.next() >= (verdict === "pass" ? 0.05 : 0.4)) return [];
      const [seen, way] = random.next() < 0.9 ? [{ verdict, ...(reason && { reason }) }, undefined] : random.pick([[{ verdict, reason: "ambiguous_match" }, undefined], [{ verdict, ...(reason && { reason }) }, random.pick(UNHEARD.decision)]] as const);
      decide("override", way, { check: code, source: workOf(i, n), observed: seen });
      return way ? [] : [{ code, ...seen }];
    }));
    const early = random.next() < 0.6 ? lift() : undefined;
    if (rarely()) decide(random.pick(["sign", "reject", "accept_unverified", "retract"]));
    // The last decision counts, also if it only asks for another version.
    const last = retracted && random.next() < 0.5 ? "retract" : decision;
    // Whoever signs against the auditor says which verdict he means.
    const no = answers[i]!.findLast(({ verdict }) => verdict === "fail");
    const against = last === "sign" && no && random.next() < 0.8 ? random.pick([no.check, no.check, no.check, "check0"]) : undefined;
    decide(last ?? "request_revision", undefined, against === undefined ? {} : { against, reason: "I have read it" });
    if (rarely()) decide(random.pick(["sign", "reject", "retract"]), random.pick(UNHEARD.decision));
    const overrides = early ?? lift();
    // A claim that waits for an answer keeps its label.
    if (rarely()) random.pick([
      () => say("claim.parked", { ...about, attempts: 1 }, KERNEL), () => say("claim.escalated", { ...about, escalation: "x" }, KERNEL),
      () => { say("claim.escalated", { ...about, escalation: `x${i}` }, KERNEL); say("escalation.answered", { escalation: `x${i}` }, PERSON); },
      () => say("claim.retracted", { ...about, reason: "human" }, PERSON, ELSEWHERE),
    ])();
    const gone = retracted && last !== "retract";
    if (gone) say("claim.retracted", { ...about, reason: "human" }, PERSON);
    if (gone && random.next() < 0.5) write(i, version + 1);
    return {
      id: ids[i], seq, premises: premises[i], kind, retracted: gone, results: checks,
      sources: sources.map(({ access, web, registry }, n) => (said[i]![n] ? { access, web, registry, results: said[i]![n], overrides: overrides[n] } : NOTHING)),
      decision: last, ...(against !== undefined && { against }), audited: auditor.method !== "none", answers: answers[i], allowAbstract,
    };
  });
  return withKernel({ claims }, () => {
    const statuses = labelClaims(new DocumentView(foldEvents(log.events, documentState), "s1" as Ulid, () => undefined));
    return ids.map((id) => shown(statuses.get(id as Ulid)!.result));
  });
}

const shown = ({ label: name, by, reason, missing }: Labelled) => ({ label: name, ...(by && { by }), ...(reason && { reason }), ...(missing && { missing }) });

export const labelOperations: readonly Operation[] = [
  {
    name: "claim.label", generate: (random) => labelInput(random), kernel: (input: LabelInput) => shown(label(input)),
    outcome: ({ label: name, by }: Labelled) => (name === "verified" ? `verified by ${by}` : name),
    outcomes: ["verified by D", "verified by M", "verified by H", "rejected", "unverified", "accepted_unverified", "authorial", "pending", "none"],
  },
  {
    name: "document.labels", generate: documentCase, kernel: kernelOf,
    outcome: (answer: Labelled[], { claims }: { claims: { kind: ClaimKind }[] }) => {
      if (answer.some(({ label: name }, i) => name === "verified" && claims[i]!.kind === "inference")) return "a verified inference";
      return answer.find(({ reason }) => reason?.startsWith("premise_") || reason === "inactive_premise")?.reason ?? "other";
    },
    outcomes: ["a verified inference", "premise_rejected", "premise_unverified", "premise_revised", "inactive_premise", "other"],
  },
];
