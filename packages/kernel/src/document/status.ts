// SPDX-License-Identifier: AGPL-3.0-only

import type { CheckCode, CheckReason, Flag, LabelledClaim, LedgerEvent, Obligation, OwnNumbers, Sha256, SourceCheckCode, Ulid } from "@keraia/schema";
import { hashJson } from "../core/index.ts";
import { OWN_NUMBERS } from "./checks.ts";
import { BINDING_CHECKS, type LabelInput, type Labelled, type Outcome, type PremiseState, type SourceInput, label, requiredSourceChecks } from "./label.ts";
import { escapeLatex } from "./latex.ts";
import type { ClaimRecord, ClaimVersion } from "./state.ts";
import { type GivenVerdict, auditorVerdicts } from "./verdicts.ts";
import type { DocumentView } from "./view.ts";

export interface ClaimStatus {
  claim: ClaimRecord;
  version: ClaimVersion;
  result: Labelled;
  /** The verdict of the auditor that counts, if there is one. That on a quotation says whether its source takes it back, and changes no label. */
  verdict: CheckEvent | null;
  /** What an inference rests on, in the order of its premises. */
  premises: PremiseState[];
  flags: Flag[];
  /** Hash of everything the label rests on, and for a title of what stands under it. A decision that names it applies only to what the person saw. */
  basis: Sha256;
}

type CheckEvent = LedgerEvent<"check.recorded">;
const outcomeOf = ({ data }: CheckEvent): Outcome => ({ verdict: data.verdict, ...("reason" in data && { reason: data.reason }) });

/** Labels of the current version of every claim, retracted ones included (label `none`). */
export function labelClaims(view: DocumentView): Map<Ulid, ClaimStatus> {
  const done = new Map<Ulid, ClaimStatus>();
  const verdictOn = auditorVerdicts(view);
  const statusOf = (claim: ClaimRecord): ClaimStatus => {
    let status = done.get(claim.id);
    if (!status) done.set(claim.id, (status = compute(claim)));
    return status;
  };
  const compute = (claim: ClaimRecord): ClaimStatus => {
    const version = claim.current;
    // A premise recorded after the inference is "revised" and is not looked into, so this recursion only goes back in the ledger.
    const premises = (version.content.premises ?? []).map((id): { state: PremiseState; basis?: Sha256 } => {
      const premise = view.claims.get(id);
      if (!premise || isRetracted(view, premise)) return { state: "retracted" };
      if (premise.current.seq >= version.seq) return { state: "revised" };
      const { result, basis } = statusOf(premise);
      return { state: result.label as PremiseState, basis };
    });
    const states = premises.map(({ state }) => state);
    const given = verdictOn(version);
    const verdict = given?.settled ? given.event : null;
    const input = labelInput(view, claim, states, verdict);
    const under = claim.slot === "heading" && [...view.claims.values()].filter((other) => isUnder(claim, other) && !isRetracted(view, other)).map(({ current }) => current.hash);
    return { claim, version, result: label(input), verdict, premises: states, flags: flagsOf(view, version, given), basis: hashJson({ claim: version.hash, input: JSON.parse(JSON.stringify(input)), premises: premises.map(({ basis }) => basis ?? null), ...(under && { under }) }) };
  };
  for (const claim of view.claims.values()) statusOf(claim);
  return done;
}

/** The decision of a person about a version that is in force: the last one, but an override concerns one check and leaves it alone. */
function decisionOn(view: DocumentView, version: ClaimVersion, verdict: CheckEvent | null = null): LabelInput["decision"] | "retract" {
  const last = view.decisionsOn(version).findLast(({ data }) => data.decision !== "override")?.data;
  switch (last?.decision) {
    // A signature overrules the failed verdict that it names, and no other one: the person has not read that.
    case "sign": return verdict?.data.verdict === "fail" && !("against" in last && last.against === verdict.data.check) ? null : "sign";
    // A section needs a title, so a title can be rejected but not taken away.
    case "retract": return version.slot === "heading" ? "reject" : "retract";
    case "reject": case "accept_unverified": return last.decision;
    default: return null;
  }
}

/** Whether a claim stands under a title. */
const isUnder = (title: ClaimRecord, { section, slot }: ClaimRecord): boolean => slot === "body" && section === title.section;

export const isRetracted = (view: DocumentView, claim: ClaimRecord): boolean => claim.state === "retracted" || decisionOn(view, claim.current) === "retract";

function labelInput(view: DocumentView, claim: ClaimRecord, premises: PremiseState[], verdict: CheckEvent | null): LabelInput {
  const version = claim.current;
  const decision = decisionOn(view, version, verdict);
  return {
    kind: version.content.kind, retracted: isRetracted(view, claim), checks: Object.fromEntries(view.checksOf(version).map((event) => [event.data.code, outcomeOf(event)])), sources: sourcesOf(view, version), premises,
    decision: decision === "retract" ? null : decision,
    auditor: view.auditor.method === "none" ? "none" : "required",
    auditorVerdict: verdict && outcomeOf(verdict), allowAbstract: view.policy.support.allow_abstract_support,
  };
}

/** What is known about the work and the snapshot behind each piece of evidence. */
export function sourcesOf(view: DocumentView, version: ClaimVersion): SourceInput[] {
  const overrides = view.decisionsOn(version).flatMap(({ data }) => (data.decision === "override" ? [data] : []));
  return version.content.evidence.map(({ fragment }): SourceInput => {
    const found = view.fragment(fragment);
    // Nothing is known about a source that the ledger does not have, so all its checks are missing.
    if (!found) return { access: "metadata", web: false, registry: false, checks: {}, overrides: [] };
    const { source, snapshot, facts } = found;
    const kind = { web: facts.origin === "web", registry: facts.origin.startsWith("registry:") };
    const checks: SourceInput["checks"] = {};
    for (const code of new Set<SourceCheckCode>([...requiredSourceChecks(kind), ...(kind.web ? [] : (["D-SNAPSHOT-ID"] as const))])) {
      // Whether a file is the work it is filed under does not change when that work is merged into another one.
      const ofFile = code === "D-SNAPSHOT-ID" || code === "D-WEB-ID";
      const event = ofFile ? [facts.source, source].flatMap((id) => view.sourceCheck(id, code, snapshot) ?? []).sort((a, b) => a.seq - b.seq).at(-1) : view.sourceCheck(source, code);
      if (event) checks[code] = outcomeOf(event);
    }
    const lifted = overrides.filter((data) => data.source === source && sameOutcome(checks[data.check], data.observed)).map(({ check }) => check);
    return { access: facts.access, ...kind, checks, overrides: [...new Set(lifted)] };
  });
}

/** An override answers one observed result. If a repeated check says something else, the person has to look again. */
const sameOutcome = (now: Outcome | undefined, seen: { verdict: string; reason?: CheckReason }) => now !== undefined && now.verdict === seen.verdict && now.reason === seen.reason;

const RECORDED_FLAGS: Partial<Record<string, Flag>> = { "D-SECONDARY": "secondary_citation", "D-SECTION": "intro_or_related" };

/** Flags tell a reader where to look; they never change a label. */
function flagsOf(view: DocumentView, version: ClaimVersion, given: GivenVerdict | null): Flag[] {
  const flags = new Set<Flag>();
  const last = new Map(view.checksOf(version).filter(({ data }) => data.code.startsWith("D-")).map(({ data }) => [data.code, data]));
  for (const [code, data] of last) {
    for (const flag of data.flags) flags.add(flag);
    if (data.verdict === "fail" && RECORDED_FLAGS[code]) flags.add(RECORDED_FLAGS[code]);
  }
  for (const { fragment } of version.content.evidence) {
    const found = view.fragment(fragment);
    if (!found) continue;
    if (found.facts.access !== "full_text") flags.add(found.facts.access === "abstract" ? "abstract_only" : "metadata_only");
    if (found.facts.origin === "web") flags.add("web_source");
    if (found.facts.hidden || found.record.flags.includes("hidden_text")) flags.add("hidden_text");
    for (const code of ["D-RETRACT", "D-VERSION"] as const) {
      const data = view.sourceCheck(found.source, code)?.data;
      for (const flag of data?.flags ?? []) flags.add(flag);
      if (code === "D-VERSION" && data?.verdict === "fail" && (data.reason === "newer_version" || data.reason === "published_version")) flags.add(data.reason);
    }
  }
  // Not before the auditor has passed it: until then the flag would tell what the auditor thinks.
  if (version.postAudit || (given?.settled && given.reworded)) flags.add("post_audit_revision");
  if (version.content.kind === "quote" && given?.event.data.verdict === "fail") flags.add("out_of_context");
  const shown = [...version.content.ir.flatMap((node) => (node.t === "text" ? [node.s] : node.t === "absence" ? [node.topic] : [])), ...version.content.evidence.map(({ quote }) => quote ?? "")];
  if (escapeLatex(shown.join(" ")).missing.length > 0) flags.add("glyph_fallback");
  return [...flags].sort();
}

/** What speaks against a version itself, by the last result of each check. A remark, like that on digits, speaks against nothing. */
export function failuresOf(view: DocumentView, version: ClaimVersion): { code: CheckCode; reason: CheckReason }[] {
  const last = new Map(view.checksOf(version).map(({ data }) => [data.code, data]));
  return [...last.values()].flatMap((data) => (data.verdict === "fail" && (data.code.startsWith("M-") || (BINDING_CHECKS as readonly CheckCode[]).includes(data.code)) ? [{ code: data.code, reason: data.reason }] : []));
}

export const isIncluded = ({ result }: Pick<ClaimStatus, "result">, target: "review" | "clean"): boolean =>
  target === "review" ? result.label !== "rejected" : result.label === "verified" || result.label === "authorial" || result.label === "accepted_unverified";

export const labelledClaim = ({ version, result, flags }: ClaimStatus): LabelledClaim => ({
  claim: version.claim, version: version.version, label: result.label as LabelledClaim["label"], ...(result.by && { by: result.by }), ...(result.reason && { reason: result.reason }), flags,
});

/** What a signature on this version has to name, because no data vouch for its numbers. */
export const ownNumbers = ({ flags }: Pick<ClaimStatus, "flags">): OwnNumbers[] => OWN_NUMBERS.filter((own) => flags.includes(own));

/**
 * Whether the signature of a person is in force. It lapses when the auditor rejects what was signed, unless it names this
 * verdict. On numbers for which no data vouch it counts only if it says so: otherwise the person may not have been told.
 * That on a title covers what stands under it, too, and lapses when somebody else writes there or takes something away.
 */
export function isSigned(view: DocumentView, status: Pick<ClaimStatus, "claim" | "version" | "verdict" | "flags">): boolean {
  const { claim, version, verdict } = status;
  if (decisionOn(view, version, verdict) !== "sign") return false;
  const { seq: signed, data } = view.decisionsOn(version).findLast(({ data }) => data.decision === "sign")!;
  const named: readonly string[] = "origins" in data ? data.origins : [];
  if (!ownNumbers(status).every((own) => named.includes(own))) return false;
  if (version.slot === "body") return true;
  return !(view.state.claimEvents.get(view.document) ?? []).some((event) => {
    const isEdit = event.type === "claim.asserted" || event.type === "claim.revised" || event.type === "claim.retracted";
    const other = isEdit && event.seq > signed && event.actor.kind !== "human" && view.has(event) && view.claims.get(event.data.claim);
    return other && isUnder(claim, other);
  });
}

/**
 * Words of the author that no check compares with evidence: their own sentences and titles, and what a claim of absence
 * says was not found. The kernel knows that somebody searched, but not whether the topic is fair or nothing fitted it.
 * Only a person can answer for them, so a release owes the signature, and no policy waives it.
 */
export const isOwnStatement = ({ version, result }: Pick<ClaimStatus, "version" | "result">): boolean =>
  result.label === "authorial" || (result.label === "verified" && version.content.kind === "absence");

/** What the claims themselves still need before a release. The gate adds what concerns the audit, the sample and the sandbox. */
export function claimObligations(view: DocumentView, statuses: Iterable<ClaimStatus>): Obligation[] {
  const { plan } = view.state.documents.get(view.document) ?? {};
  const title: Obligation[] = plan === undefined || view.titleRead ? [] : [{ code: "unsigned_plan", plan }];
  return title.concat([...statuses].flatMap((status): Obligation[] => {
    const { version, result, verdict, flags } = status;
    const { kind } = version.content;
    const claim = { claim: version.claim, version: version.version };
    const signed = isSigned(view, status);
    if (result.label === "pending") return [{ code: "pending_check", claim }];
    if (result.label === "unverified") return [{ code: kind === "inference" && !signed ? "unsigned_inference" : "unverified_claim", claim }];
    // The words are exact and stay `verified`, but the auditor sees that their source takes them back.
    if (kind === "quote" && result.label === "verified" && verdict?.data.verdict === "fail" && !signed) return [{ code: "disputed_quote", claim }];
    const owed = kind === "absence" ? "unsigned_absence" : flags.includes("digits") ? "unsigned_digits" : "unsigned_authorial";
    const origins = ownNumbers(status);
    return isOwnStatement(status) && !signed ? [{ code: owed, claim, ...(origins.length > 0 && { origins }) }] : [];
  }));
}

