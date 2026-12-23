// SPDX-License-Identifier: AGPL-3.0-only

import type { DocumentView } from "@keraia/kernel/document";
import { residualError } from "@keraia/kernel/release";
import type { ClaimRef, ResidualError } from "@keraia/schema";
import type { ReleaseRecord } from "./state.ts";

export interface Sample {
  /** Of all draws of the release together. A draw is never repeated, so no claim is in two of them. */
  readonly population: number;
  readonly claims: readonly ClaimRef[];
  readonly residual: ResidualError;
}

const ERRORS: ReadonlySet<string> = new Set(["reject", "retract", "request_revision"]);

/** What a person made of the claims that were drawn for him, counted as in the report of the kernel (bundle format 8.7). */
export function sampleOf({ samples }: ReleaseRecord, view: DocumentView): Sample | null {
  if (samples.length === 0) return null;
  const claims = samples.flatMap(({ data }) => data.claims);
  const answers = claims.flatMap(({ claim: id, version }): boolean[] => {
    const claim = view.claims.get(id);
    const drawn = claim?.versions.find((known) => known.version === version);
    if (!claim || !drawn) return [];
    const decision = view.decisionsOn(drawn).findLast(({ data }) => data.decision !== "override")?.data.decision;
    const isLater = claim.current.version > version;
    return isLater || decision !== undefined || claim.state === "retracted" ? [isLater || (decision !== undefined && ERRORS.has(decision))] : [];
  });
  return { population: samples.reduce((sum, { data }) => sum + data.population.length, 0), claims, residual: residualError(answers.filter(Boolean).length, answers.length) };
}
