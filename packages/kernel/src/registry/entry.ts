// SPDX-License-Identifier: AGPL-3.0-only

import type { AlgorithmId, CheckRecord, SourceId, Verdict } from "@keraia/schema";
import { type Derivation, IDENTITY_ALGORITHM, type Identity, deriveIdentity } from "./identity.ts";
import type { Answers } from "./inquiry.ts";
import type { Question } from "./questions.ts";
import { RETRACTION_ALGORITHM, type RetractionStatus, VERSION_ALGORITHM, type VersionStatus, deriveRetraction, deriveVersion } from "./status.ts";
import { type ClaimedWork, type CslItem, claimedWork } from "./work.ts";

/** Everything the registries say about one CSL-JSON item: an entry of a bibliography or a source. */
export interface EntryStatus {
  claim: ClaimedWork;
  /** `fail` if the identity or the retraction check fails, `pass` if both pass. The version is advice and does not count. */
  verdict: Verdict;
  identity: Identity;
  retraction: RetractionStatus;
  version: VersionStatus;
  /** Every known ID of the work, the resolved one first. Empty unless the identity passed. */
  ids: SourceId[];
  open: Question[];
}

/**
 * Derives D-ID, D-RETRACT and D-VERSION. `verify` calls it with the responses recorded for the
 * entry and compares; whoever is online asks the open questions and calls it again.
 */
export function deriveEntry(csl: CslItem, answers: Answers): EntryStatus {
  const claim = claimedWork(csl);
  const identity = deriveIdentity(claim, answers);
  const unknown = { verdict: "inconclusive", reason: "no_identifier", flags: [], notices: [], evidence: [], open: [] } satisfies RetractionStatus;
  let [retraction, version]: [RetractionStatus, VersionStatus] = [unknown, unknown];
  const ids = new Set<SourceId>();
  // A wrong year or author does not change which work it is, but an identifier of another work does.
  const isKnown = identity.verdict === "pass" || ["author_mismatch", "year_mismatch", "title_mismatch"].includes(identity.reason ?? "");
  if (isKnown) {
    if (identity.resolved !== undefined) ids.add(identity.resolved);
    for (const work of identity.works.length > 0 ? identity.works : identity.suggestion ? [identity.suggestion] : []) for (const id of [...work.ids, ...work.published]) ids.add(id);
    const [cited, ...others] = ids;
    // The title that the work really has: the entry may have a slip in it.
    const [title = claim.title] = identity.works.find((work) => work.ids.includes(cited!))?.titles ?? [];
    if (cited !== undefined) retraction = deriveRetraction(cited, others, answers, { ...claim, ...(title !== undefined && { title }) });
    version = deriveVersion(claim, identity.works, answers);
  }
  const verdicts = [identity.verdict, retraction.verdict];
  return {
    claim, identity, retraction, version, ids: identity.verdict === "pass" ? [...ids] : [], open: [...identity.open, ...retraction.open, ...version.open],
    verdict: verdicts.includes("fail") ? "fail" : verdicts.includes("inconclusive") ? "inconclusive" : "pass",
  };
}

/** A check as `check.recorded` stores it, before the kernel gives it an ID and a target. */
export type CheckDraft = CheckRecord extends infer R ? (R extends CheckRecord ? Omit<R, "check" | "target"> : never) : never;

export function draftCheck(code: CheckRecord["code"], algorithm: AlgorithmId, { verdict, reason, flags, evidence, resolved, reinstated }: Derivation & { resolved?: SourceId; reinstated?: true }): CheckDraft {
  const common = { code, algorithm, inputs: [], responses: evidence, flags, ...(resolved !== undefined && { resolved }) };
  return verdict === "pass" ? { ...common, verdict, ...(reinstated && { reinstated }) } : { ...common, verdict, reason: reason ?? "checker_error" };
}

/** The three checks of an entry or a source, in this order. */
export const entryChecks = ({ identity, retraction, version }: Pick<EntryStatus, "identity" | "retraction" | "version">): CheckDraft[] => [
  draftCheck("D-ID", IDENTITY_ALGORITHM, identity), draftCheck("D-RETRACT", RETRACTION_ALGORITHM, retraction), draftCheck("D-VERSION", VERSION_ALGORITHM, version),
];
