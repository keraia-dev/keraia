// SPDX-License-Identifier: AGPL-3.0-only

// Verdicts of models and programs about claims: whose count, and when (spec 6.10, EVENTS.md "Checks").

import type { CheckReason, LedgerEvent, RoleBinding, Ulid } from "@keraia/schema";
import { jcs } from "../core/index.ts";
import { bareWords, statementOf } from "./sentence.ts";
import type { ClaimVersion } from "./state.ts";
import type { DocumentView } from "./view.ts";

type CheckEvent = LedgerEvent<"check.recorded">;
type ProbeEvent = LedgerEvent<"probe.recorded">;
const bySeq = (a: { seq: number }, b: { seq: number }): number => a.seq - b.seq;

/** These say something about the technique and nothing about the claim. Only after one of them may the same verifier be asked again. */
const TECHNICAL: ReadonlySet<CheckReason> = new Set(["offline", "timeout", "worker_unavailable", "checker_error", "malformed_output", "provider_refusal", "provider_error", "model_mismatch"]);
export const isTechnicalReason = (reason: CheckReason): boolean => TECHNICAL.has(reason);
export const isTechnical = ({ data }: CheckEvent): boolean => "reason" in data && isTechnicalReason(data.reason);

/** Another model, family, prompt or set of weights is another verifier; another call is not. */
function verifierOf({ actor, data: { method = {} } }: CheckEvent): string {
  const { call: _call, ...how } = method;
  return jcs({ actor, how });
}

/** The verdict of each verifier that counts: the first one, because otherwise one could ask until the answer pleases. */
export function firstVerdicts(events: Iterable<CheckEvent>): Map<string, CheckEvent> {
  const found = new Map<string, CheckEvent>();
  for (const event of events) {
    const verifier = verifierOf(event);
    const earlier = found.get(verifier);
    if (!earlier || isTechnical(earlier)) found.set(verifier, event);
  }
  return found;
}

/** The model and the family that fill a role; where they run does not matter. */
function identity(binding: RoleBinding): string {
  const { endpoint: _endpoint, ...who } = binding as RoleBinding & { endpoint?: string };
  return jcs(who);
}

/** Whether an audit was one of this branch, which had all its claims, by the auditor of this session, with the prompt of this session. */
export const isAuditFor = (view: DocumentView, event: LedgerEvent<"audit.started">): boolean =>
  event.data.claims.every(({ claim, version }) => view.claims.get(claim)?.versions.some((known) => known.version === version && known.seq < event.seq)) && view.has(event) && event.data.document === view.document && identity(event.data.auditor) === identity(view.auditor) && event.data.prompt === view.auditorPrompt;

function auditsOf(view: DocumentView): { from: number; to: number; completed: boolean }[] {
  if (view.auditor.method === "none") return [];
  return view.state.audits.filter((event) => isAuditFor(view, event)).map(({ seq, data }) => {
    const end = view.state.auditEnds.get(data.audit);
    return end && view.has(end) ? { from: seq, to: end.seq, completed: end.data.outcome === "completed" } : { from: seq, to: Infinity, completed: false };
  });
}

export interface GivenVerdict {
  event: CheckEvent;
  /** It counts. A verdict that does not is a pass from an audit that has not come to its end. */
  settled: boolean;
  /** It is a pass, but before anybody wrote this, the auditor had rejected the same words, or another statement on one of these passages. */
  reworded: boolean;
}

/** The words behind evidence. A second reading gives them another fragment, and a mirror another source, but they are the same. */
export const passagesOf = (view: DocumentView, fragments: Iterable<Ulid>): ReadonlySet<string> => new Set([...fragments].map((id) => view.state.fragments.get(id)?.record.exactHash ?? id));

const passagesUnder = (view: DocumentView, { content }: Pick<ClaimVersion, "content">) => passagesOf(view, content.evidence.map(({ fragment }) => fragment));

/** What an auditor is asked about: a statement and the passages under it. Whoever writes both again, wherever that is, asks nothing new. */
export const questionOf = (view: DocumentView, version: Pick<ClaimVersion, "content">): string =>
  jcs([version.content.kind, statementOf(version.content), [...passagesUnder(view, version)].sort()]);

/** The verdict that the auditor in office has given on what a version says, if there is one. */
export function auditorVerdicts(view: DocumentView): (version: ClaimVersion) => GivenVerdict | null {
  const audits = auditsOf(view);
  if (audits.length === 0) return () => null;
  // Nobody audits what he wrote, and an answer outside of an audit comes from nobody in particular.
  const given = (version: ClaimVersion) => view.checksOf(version, "M-SUPPORT-AUDIT").filter(({ seq, actor }) => (actor.kind === "tool" || (actor.kind === "model" && actor.role === "auditor")) && audits.some(({ from, to }) => from < seq && seq < to));
  const questions = new Map<string, { first: ClaimVersion; answers: CheckEvent[] }>();
  for (const version of [...view.claims.values()].flatMap(({ versions }) => versions).sort(bySeq)) {
    const key = questionOf(view, version);
    const { first, answers } = questions.get(key) ?? { first: version, answers: [] };
    questions.set(key, { first, answers: [...answers, ...given(version)].sort(bySeq) });
  }
  const all = [...questions.values()].flatMap(({ answers }) => answers).sort(bySeq);
  // If more than one model answered in the name of the auditor, the last one to say something about a claim is in office.
  const last = all.findLast((event) => !isTechnical(event)) ?? all.at(-1);
  if (!last) return () => null;
  const verdicts = new Map([...questions].flatMap(([key, { first, answers }]) => { const event = firstVerdicts(answers).get(verifierOf(last)); return event ? [[key, { first, event }] as const] : []; }));
  const rejected = [...verdicts.values()].flatMap(({ first, event }) => (event.data.verdict === "fail" ? [{ seq: event.seq, words: bareWords(first.content), passages: passagesUnder(view, first) }] : []));
  return (version) => {
    const { first, event } = verdicts.get(questionOf(view, version)) ?? {};
    if (!first || !event) return null;
    if (event.data.verdict !== "pass") return { event, settled: true, reworded: false };
    const before = rejected.filter(({ seq }) => seq < first.seq);
    const [words, passages] = before.length > 0 ? [bareWords(first.content), passagesUnder(view, first)] : ["", new Set<string>()];
    return {
      event,
      // Before an audit has come to its end, nobody knows whether this auditor would have noticed the altered claims in it.
      settled: audits.some(({ to, completed }) => completed && to > event.seq),
      reworded: before.some((other) => other.words === words || [...other.passages].some((passage) => passages.has(passage))),
    };
  };
}

/** Says which verdict of the auditor counts for a version, if one does. */
export function auditorOf(view: DocumentView): (version: ClaimVersion) => CheckEvent | null {
  const verdictOn = auditorVerdicts(view);
  return (version) => {
    const verdict = verdictOn(version);
    return verdict?.settled ? verdict.event : null;
  };
}

/** These turn a claim round, so the statement is wrong only if the claim is right. All others are wrong either way. */
const TURNED: ReadonlySet<ProbeEvent["data"]["kind"]> = new Set(["antonym", "comparison_swap", "negation", "number_exchange", "number_swap"]);

/**
 * Of the probes of one audit, those that say how much its auditor notices in paraphrases (EVENTS.md, "Which probes count").
 * `checks` are what the same audit recorded about claims. Where the auditor rejects a claim, its opposite may be true.
 */
export function measuringProbes(probes: readonly ProbeEvent[], checks: readonly CheckEvent[]): ProbeEvent[] {
  const rejected = new Set(checks.flatMap(({ data: { code, verdict, target } }) => (code === "M-SUPPORT-AUDIT" && verdict === "fail" && "claim" in target ? [`${target.claim}/${target.version}`] : [])));
  return probes.filter(({ data: { kind, control, of } }) => !control && kind !== "opposite" && kind !== "context" && !(TURNED.has(kind) && rejected.has(`${of.claim}/${of.version}`)));
}
