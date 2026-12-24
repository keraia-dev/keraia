// SPDX-License-Identifier: AGPL-3.0-only

// Everything the generator may know of a claim. This is a list of what is allowed and not of what is forbidden: whoever
// writes a text for the generator takes it from here. So nothing in this folder asks for a label, because a label holds
// what the auditor said, and the state of a premise here is what the generator could work out by itself (AUDIT-01).

import { type ClaimRecord, type ClaimVersion, type DocumentView, type PremiseState, label, sourcesOf } from "@keraia/kernel/document";
import type { CheckCode, Handle, Ulid } from "@keraia/schema";

export interface KnownClaim {
  readonly id: Ulid;
  readonly handle: Handle;
  readonly section: string;
  readonly kind: string;
  readonly state: ClaimRecord["state"];
  readonly line: string;
  /** What has to be done about it, from closed lists, or nothing. */
  readonly open?: string;
  /** The support check has not answered yet and is going to. */
  readonly isPending: boolean;
}

const lastCheck = (view: DocumentView, version: ClaimVersion, code: CheckCode) => view.checksOf(version, code).at(-1)?.data;

export const isTakenOut = (view: DocumentView, claim: ClaimRecord): boolean =>
  claim.state === "retracted" || (claim.slot === "body" && view.decisionsOn(claim.current).some(({ data }) => data.decision === "retract"));

/** Why the kernel itself will not let the claim into a document: a failed check of the claim, of its source or of what an inference rests on. */
function rejection(view: DocumentView, claim: ClaimRecord): string | undefined {
  const { current } = claim;
  const { kind } = current.content;
  const premises = (current.content.premises ?? []).map((id): PremiseState => {
    const premise = view.claims.get(id);
    if (!premise || isTakenOut(view, premise)) return "retracted";
    if (premise.current.seq >= current.seq) return "revised";
    return rejection(view, premise) === undefined ? "verified" : "rejected";
  });
  const checks = Object.fromEntries(view.checksOf(current).filter(({ data }) => data.code.startsWith("D-")).map(({ data }) => [data.code, { verdict: data.verdict, ...("reason" in data && { reason: data.reason }) }]));
  const result = label({ kind, retracted: false, checks, sources: sourcesOf(view, current), premises, decision: null, auditor: "none", auditorVerdict: null, allowAbstract: true });
  return result.label === "rejected" ? result.reason ?? "rejected" : undefined;
}

/** `hasChecker`: somebody answers for paraphrases. Without one nothing is waited for. */
export function knownClaims(view: DocumentView, hasChecker: boolean): KnownClaim[] {
  return [...view.claims.values()].flatMap((claim): KnownClaim[] => {
    if (!claim.handle || isTakenOut(view, claim)) return [];
    const { id, handle, section, state, current } = claim;
    const { kind, cm } = current.content;
    const support = kind === "paraphrase" ? lastCheck(view, current, "M-SUPPORT-CHECK") : undefined;
    const decided = view.decisionsOn(current).findLast(({ data }) => data.decision !== "override")?.data.decision;
    const problem = rejection(view, claim);
    const open = state !== "active" ? undefined
      : decided === "request_revision" ? "a person asks for another version"
      // A person has taken it upon themselves.
      : decided !== undefined ? undefined
      : problem !== undefined ? `fails ${problem}`
      : support?.verdict === "fail" ? `support check: fail ${support.reason}`
      : undefined;
    return [{ id, handle, section, kind, state, line: cm, ...(open !== undefined && { open }), isPending: hasChecker && kind === "paraphrase" && support === undefined && problem === undefined }];
  });
}

/** Paraphrases of the document that the support check has not answered yet. It is not asked about what the kernel rejects (select.ts of verify), so nobody may wait for that. */
export const uncheckedClaims = (view: DocumentView): number =>
  [...view.claims.values()].filter((claim) => claim.state === "active" && claim.current.content.kind === "paraphrase" && !lastCheck(view, claim.current, "M-SUPPORT-CHECK") && !isTakenOut(view, claim) && rejection(view, claim) === undefined).length;

/** A verdict of the checker in the words of its closed list. */
export function supportOf(view: DocumentView, claim: ClaimRecord): string | undefined {
  const data = lastCheck(view, claim.current, "M-SUPPORT-CHECK");
  return data && data.verdict !== "pass" ? `${data.verdict} ${data.reason}` : undefined;
}
