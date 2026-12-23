// SPDX-License-Identifier: AGPL-3.0-only

// What a person has to look at, and how urgent it is (spec 9.5; plan, rule 1). Everything follows from the claim as it is
// now, so a reason that has gone gives no item, and one that comes back gives one again.

import { type ClaimStatus, type ClaimVersion, type DocumentView, attemptsOn, isOwnStatement, isSigned, requiredSourceChecks } from "@keraia/kernel/document";
import type { EventData, Flag, LedgerEvent, SourceCheckCode, SourceId } from "@keraia/schema";

export type QueueKind = EventData<"queue.item_created">["kind"];

/** 1 is the most urgent. */
export const PRIORITY: Readonly<Record<QueueKind, number>> = {
  inference: 1, authorial_digits: 1, authorial: 1, absence: 1, auditor_rejected: 2, inconclusive: 3, verifier_disagreement: 4, parked: 5, retried: 5, post_audit_revision: 6, flag: 7, source_check: 7, sample: 8,
};

/** These say nothing against the claim, but that a person should compare it with its source. */
const WORTH_A_LOOK: ReadonlySet<Flag> = new Set<Flag>(["secondary_citation", "glyph_fallback", "hidden_text"]);

/**
 * Whether the decision in force does to the label what the person wanted. A signature that a later verdict or premise has
 * undone does not, or one on a title under which somebody has written since, so the claim comes back. A refusal always does:
 * it needs nothing to be true.
 */
export function isSettled(view: DocumentView, status: ClaimStatus): boolean {
  const { version, result } = status;
  switch (view.decisionsOn(version).findLast(({ data }) => data.decision !== "override")?.data.decision) {
    case "sign": return isSigned(view, status) && (isOwnStatement(status) || version.content.kind === "quote" || (result.label === "verified" && result.by === "H"));
    case "accept_unverified": return result.label === "accepted_unverified";
    case "reject": case "retract": case "request_revision": return true;
    default: return false;
  }
}

/** Why a person has to look at a claim, the most urgent reason first. Made once for a view. */
export function needsIn(view: DocumentView): (status: ClaimStatus) => QueueKind[] {
  const checker = (version: ClaimVersion) => view.checksOf(version, "M-SUPPORT-CHECK").map(({ data }) => data.verdict);
  // Counting the attempts of a line reads all claims, so it is asked only where something was rejected at all.
  const hasFailures = [...view.claims.values()].some(({ versions }) => versions.some((version) => checker(version).includes("fail")));
  const isRetried = (version: ClaimVersion) => hasFailures && attemptsOn(view, version.content.evidence.map(({ fragment }) => fragment)).total > 0;

  return (status) => {
    const { claim, version, result, flags } = status;
    const verdict = status.verdict?.data.verdict;
    if (result.label === "none" || isSettled(view, status)) return [];
    const { kind } = version.content;
    const checked = checker(version);
    const reasons: [QueueKind, boolean][] = [
      ["inference", kind === "inference"],
      ["authorial_digits", kind === "authorial" && flags.includes("digits")],
      ["authorial", kind === "authorial"],
      // Apart from the sentences of the author: whoever signs it has to look at the searches, so it must not be one of many.
      ["absence", kind === "absence" && isOwnStatement(status)],
      ["auditor_rejected", verdict === "fail"],
      ["inconclusive", result.label === "unverified"],
      ["verifier_disagreement", verdict === "pass" && checked.includes("fail")],
      ["parked", claim.state === "parked"],
      ["retried", kind === "paraphrase" && checked.includes("pass") && isRetried(version)],
      ["post_audit_revision", flags.includes("post_audit_revision")],
      ["flag", flags.some((flag) => WORTH_A_LOOK.has(flag))],
    ];
    return reasons.flatMap(([reason, applies]) => (applies ? [reason] : []));
  };
}

type CheckEvent = LedgerEvent<"check.recorded">;

/** A result about a cited work that keeps a claim out of the text, and that a person may lift with a reason. */
export function failedSources(view: DocumentView, { version }: Pick<ClaimStatus, "version">): { source: SourceId; result: CheckEvent }[] {
  const overrides = view.decisionsOn(version).flatMap(({ data }) => (data.decision === "override" ? [data] : []));
  return version.content.evidence.flatMap(({ fragment }) => {
    const place = view.fragment(fragment);
    if (!place) return [];
    const { source, snapshot, facts } = place;
    const web = facts.origin === "web";
    const codes = new Set<SourceCheckCode>([...requiredSourceChecks({ web, registry: facts.origin.startsWith("registry:") }), ...(web ? [] : (["D-SNAPSHOT-ID"] as const))]);
    return [...codes].flatMap((code) => {
      // Whether a file is the work it is filed under is recorded with the name the work had then.
      const known = code === "D-SNAPSHOT-ID" || code === "D-WEB-ID" ? [facts.source, source].flatMap((id) => view.sourceCheck(id, code, snapshot) ?? []) : [view.sourceCheck(source, code) ?? []].flat();
      const result = known.toSorted((a, b) => a.seq - b.seq).at(-1);
      if (result?.data.verdict !== "fail") return [];
      const { reason } = result.data;
      return overrides.some(({ check, source: of, observed }) => check === code && of === source && observed.verdict === "fail" && observed.reason === reason) ? [] : [{ source, result }];
    });
  });
}
