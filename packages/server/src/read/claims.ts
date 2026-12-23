// SPDX-License-Identifier: AGPL-3.0-only

// Claims as clients see them. Every label stands next to its claim and version, and both come from the same look.

import type { ClaimModel, ClaimStatus, ClaimVersion as Version } from "@keraia/kernel/document";
import { attemptsOn, firstVerdicts } from "@keraia/kernel/document";
import type { Evidence, LedgerEvent, RoleBinding } from "@keraia/schema";
import type { Claim, ClaimState, ClaimSummary, ClaimVersion, CheckView, EvidenceView, RenderSegment, RunMatch, StatusVector, VerdictOrPending, VerifierResult } from "../contract/index.ts";
import type { ClaimRules } from "../ports/index.ts";
import { displayText, kernelMark } from "../text.ts";
import type { Ask } from "./ask.ts";
import type { DocumentLook } from "./look.ts";
import { actorView, configured, decisionView, verifierOf } from "./people.ts";
import { Works, checkView } from "./works.ts";

type CheckEvent = LedgerEvent<"check.recorded">;
type Runs = ClaimModel["runs"] | undefined;

/** Whether the words that are shown as a quotation were found in the source. */
const isAnchored = (doc: DocumentLook, version: Version): boolean => doc.view.checksOf(version, "D-ANCHOR").at(-1)?.data.verdict === "pass";

/** What the model said the source contains. It points, and it proves nothing. */
const wordsOf = ({ anchor }: Evidence): string => (!anchor ? "" : "exact" in anchor ? anchor.exact : `${anchor.start} … ${anchor.end}`);

export function claimState(doc: DocumentLook, status: ClaimStatus, rules: ClaimRules = doc.rules): ClaimState {
  const { claim, version, result, flags } = status;
  const gone = result.label === "none";
  // A claim without a label is shown as the weakest there is, for a client that does not look at the state (server.md 9.2).
  const label = result.label === "none" ? ("rejected" as const) : result.label;
  const by = doc.rules.by(status);
  return {
    claim: claim.id, version: version.version, handle: claim.handle ?? "c:00000", kind: version.content.kind, state: gone ? "retracted" : claim.state,
    label, ...(by && { by }), ...(result.reason && { reason: result.reason }),
    ...(label === "pending" && { missing: [...new Set(result.missing)] }),
    flags, basis: rules.basis(status),
  };
}

/** The words of a label. No other text of an answer may look like them, and only this function writes them. */
const mark = ({ label, by }: Pick<ClaimState, "label" | "by">): RenderSegment => ({ style: "status", text: kernelMark(`${label.replace("_", " ")}${by ? ` [${by}]` : ""}`) });

/** The JSON form of the kernel's render model, one segment for each piece and the label behind them. */
export function segmentsOf(doc: DocumentLook, status: ClaimStatus, state: Pick<ClaimState, "label" | "by">, runs: Runs = doc.runsOf(status)): RenderSegment[] {
  const { claim, version } = status;
  const { view } = doc;
  const evidence = new Map(version.content.evidence.map((item) => [item.id, item]));
  const anchored = isAnchored(doc, version);
  const segments = (runs ?? [{ t: "text", text: version.content.cm }]).flatMap((run): RenderSegment[] => {
    switch (run.t) {
      case "text": return [{ style: "model_text", text: displayText(run.text) }];
      case "query": return [{ style: "query", text: displayText(run.text) }];
      case "kernel": return [{ style: "absence", text: displayText(run.text) }];
      case "quote": case "value":
        // Words that are not in the source are words of the model, whatever it called them.
        return anchored ? [{ style: run.t, text: displayText(run.text), evidence: run.evidence }] : [{ style: "model_text", text: displayText(wordsOf(evidence.get(run.evidence)!)) }];
      case "cite": return run.sources.map((source) => ({
        style: "cite" as const, text: displayText(`[${doc.look.kernel.bibkeys.get(source) ?? source}]`),
        evidence: run.evidence.find((id) => view.fragment(evidence.get(id)!.fragment)?.source === source) ?? run.evidence[0]!,
      }));
    }
  });
  // A title is always the author's own, so nothing is said about it unless something is wrong.
  return claim.slot === "heading" && state.label === "authorial" ? segments : [...segments, mark(state)];
}

export function claimSummary(ask: Ask, doc: DocumentLook, status: ClaimStatus): ClaimSummary {
  const { claim, version } = status;
  const state = claimState(doc, status);
  const decision = doc.rules.decision(version);
  return {
    ...state, document: doc.slug, section: claim.section, slot: claim.slot, paragraph: claim.paragraph, ord: claim.ord,
    segments: segmentsOf(doc, status, state), author: actorView(version.author), decision: decision ? decisionView(ask, decision) : null,
  };
}

// ---- status vector

/** Families of the models that took part in this document, from their answers: whoever wrote a claim, and whoever answered in a conversation it asked for. */
export function writersOf(doc: DocumentLook): ReadonlySet<string> {
  return new Set([...[...doc.view.claims.values()].flatMap(({ current: { author } }) => (author.kind === "model" ? [author.family] : [])), ...doc.view.colleagues()]);
}

const others = (count: number) => (count > 1 ? { others: count - 1 } : {});

export function vectorOf(ask: Ask, doc: DocumentLook, { version }: ClaimStatus): StatusVector {
  const { view, rules } = doc;
  const checks = view.checksOf(version);
  const count = (code: string) => checks.filter(({ data }) => data.code === code).length;
  const binding = rules.bindingChecks(version);
  const verdicts = binding.map(({ code, result }): VerdictOrPending => (code === "D-NUM-AUTHORIAL" ? (result ? "pass" : "pending") : (result?.data.verdict ?? "pending")));
  const decision = rules.decision(version);
  const judged = version.content.kind === "paraphrase";
  return {
    binding: {
      state: verdicts.includes("fail") ? "fail" : verdicts.includes("pending") ? "pending" : verdicts.includes("inconclusive") ? "inconclusive" : "pass",
      problems: binding.flatMap(({ result, code }) => (result && result.data.verdict !== "pass" ? [checkView(result, others(count(code)))] : [])),
    },
    source: rules.sources(version).flatMap(({ result, code, source }) => (result ? [checkView(result, others(new Works(ask).checks(source).filter(({ data }) => data.code === code).length))] : [])),
    checker: judged ? checkerOf(ask, doc, version) : null,
    // The words of a quotation wait for nobody, so its auditor is shown only where he has said something about its source.
    auditor: judged || (version.content.kind === "quote" && rules.verdict(version)) ? auditorResult(ask, doc, version) : null,
    human: decision ? decisionView(ask, decision) : null,
  };
}

const named = (binding: RoleBinding | undefined): string => JSON.stringify(binding && { ...binding, endpoint: undefined });

function resultOf(ask: Ask, doc: DocumentLook, event: CheckEvent, current: boolean, all: number): VerifierResult {
  const { data } = event;
  return {
    check: data.check, state: data.verdict, ...("reason" in data && { reason: data.reason }), ...(data.issue && { issue: data.issue }), ...(data.score !== undefined && { score: data.score }),
    identity: verifierOf(ask, event, writersOf(doc)), current, ...others(all), at: event.ts,
  };
}

/** The first verdict of the checker of this session. Its `pass` verifies nothing; the label never rests on it. */
function checkerOf(ask: Ask, doc: DocumentLook, version: Version): VerifierResult | null {
  const { sessions } = ask.look.facts;
  const binding = sessions.get(doc.view.session)?.started?.data.roles.checker ?? { method: "none" };
  const all = doc.view.checksOf(version, "M-SUPPORT-CHECK");
  const own = all.filter(({ session }) => named(sessions.get(session!)?.started?.data.roles.checker) === named(binding));
  const [first] = firstVerdicts(own).values();
  if (first) return resultOf(ask, doc, first, true, all.length);
  if (binding.method !== "none") return { state: "pending", identity: configured(binding), current: true, ...others(all.length + 1) };
  const last = all.at(-1);
  return last ? resultOf(ask, doc, last, false, all.length) : null;
}

/** The verdict that counts for the label; while there is none, that one is awaited, or whose it was before. */
function auditorResult(ask: Ask, doc: DocumentLook, version: Version): VerifierResult | null {
  const all = doc.view.checksOf(version, "M-SUPPORT-AUDIT");
  const verdict = doc.rules.verdict(version);
  if (verdict) return resultOf(ask, doc, verdict, true, all.length);
  // Also for a `pass` from an audit that has not come to its end: until then nobody knows what this auditor overlooks.
  if (doc.view.auditor.method !== "none") return { state: "pending", identity: configured(doc.view.auditor), current: true, ...others(all.length + 1) };
  const last = all.at(-1);
  return last ? resultOf(ask, doc, last, false, all.length) : null;
}

// ---- one claim

export function evidenceViews(ask: Ask, doc: DocumentLook, version: Version): EvidenceView[] {
  const anchored = isAnchored(doc, version);
  const works = new Works(ask);
  return version.content.evidence.flatMap((item): EvidenceView[] => {
    const place = doc.view.fragment(item.fragment);
    if (!place) return [];
    const { record, source, refs, snapshot } = place;
    // What stands here is in the events, but it is shown only while its source can be opened beside it (READ-14).
    if (anchored && refs) ask.draft.prove(refs.text);
    const words = wordsOf(item);
    const quote = anchored && item.relation !== "supportedBy" ? item.quote : undefined;
    const stored = ask.look.facts.files.get(snapshot)?.stored;
    const line = works.line(source, stored);
    return [{
      evidence: item.id, fragment: item.fragment, relation: item.relation,
      ...(quote !== undefined && { quote }),
      ...(words !== "" && { anchor: displayText(words) }),
      ...(anchored && item.span && { span: { start: item.span.start - record.start, end: item.span.end - record.start } }),
      ...(record.page !== undefined && { page: record.page }), ...(record.section && record.section.label !== "" && { section: displayText(record.section.label) }),
      source: line,
    }];
  });
}

/** Every version, the newest first, each with the results and the decision that were given to exactly this one. */
export function versionsOf(ask: Ask, doc: DocumentLook, status: ClaimStatus): ClaimVersion[] {
  return status.claim.versions.toReversed().map((version) => {
    const present = version === status.version;
    const then = present ? { status, runs: undefined, rules: doc.rules } : doc.asVersion(status.claim, version);
    const { label, by, reason } = claimState(doc, then.status, then.rules);
    const at = ask.look.kernel.claimEvents.get(doc.slug)?.find(({ seq }) => seq === version.seq)?.ts;
    const decision = then.rules.decision(version);
    const counts = new Set<CheckEvent | undefined>([
      ...then.rules.bindingChecks(version).map(({ result }) => result), then.rules.verdict(version) ?? undefined, firstVerdicts(doc.view.checksOf(version, "M-SUPPORT-CHECK")).values().next().value,
      // Flags and whatever else has one last result.
      ...new Map(doc.view.checksOf(version).filter(({ data }) => data.code.startsWith("D-")).map((event) => [event.data.code, event])).values(),
    ]);
    const all = (ask.look.kernel.checks.get(status.claim.id) ?? []).filter((event) => doc.view.has(event) && "claim" in event.data.target && event.data.target.version === version.version);
    return {
      version: version.version, at: at!, author: actorView(version.author), cm: version.content.cm, segments: segmentsOf(doc, then.status, { label, ...(by && { by }) }, then.runs),
      label, ...(by && { by }), ...(reason && { reason }), postAudit: version.postAudit,
      checks: all.map((event): CheckView => checkView(event, { counts: counts.has(event) })), decision: decision ? decisionView(ask, decision) : null,
    };
  });
}

/** Where the numbers of an authorial claim were printed by a command. */
export function runMatches(ask: Ask, doc: DocumentLook, version: Version): RunMatch[] {
  const found = doc.view.checksOf(version, "D-NUM-RUN").at(-1)?.data.runs ?? [];
  return found.flatMap(({ exec, offset }): RunMatch[] => {
    const run = ask.look.facts.runs.get(exec);
    return run ? [{ run: exec, command: ask.draft.fill([run.started.data.command], displayText), ...(run.ended?.data.exit !== undefined && { exit: run.ended.data.exit }), offset }] : [];
  });
}

/** What the ledger knows of where the numbers of an authorial claim come from. */
export const numbersIn = (doc: DocumentLook, version: Version): Claim["numbers"] =>
  (doc.view.checksOf(version, "D-NUM-RUN").at(-1)?.data.numbers ?? []).map(({ number, origin }) => ({ number: displayText(number), origin }));

export function attemptsOf(doc: DocumentLook, version: Version): { failed: number; limit: number } {
  const { total } = attemptsOn(doc.view, version.content.evidence.map(({ fragment }) => fragment), Infinity);
  return { failed: total, limit: doc.view.policy.support.max_attempts_per_line };
}

/** Every work that a version cites. */
export const citesOf = (doc: DocumentLook, version: Version): Set<string> => new Set(version.content.evidence.flatMap(({ fragment }) => doc.view.fragment(fragment)?.source ?? []));
