// SPDX-License-Identifier: AGPL-3.0-only

import type { SourceId } from "@keraia/schema";
import type { State } from "../ports.ts";
import { viewIn } from "../verify/facts.ts";
import { newFindings } from "./changes.ts";
import type { ReleaseRecord } from "./state.ts";

export interface Notice { readonly code: "source_retracted" | "source_corrected"; readonly source: SourceId; readonly at: string }

/**
 * What became known about the works of a release after its signature. The release itself stays as it was signed; only this
 * list grows (RELEASE-04). What was known before is in the statement, or in the flags of the claims.
 */
export function noticesOf(state: State, { signed, gate }: ReleaseRecord): Notice[] {
  if (!signed || !gate?.built) return [];
  const { branch, labels } = gate.built.data;
  const view = viewIn(state, branch);
  const cited = new Set(labels.flatMap(({ claim, version }) => view.claims.get(claim)?.versions.find((known) => known.version === version)?.content.evidence ?? []).flatMap(({ fragment }): SourceId[] => {
    const found = view.fragment(fragment);
    return found ? [found.facts.source, found.source] : [];
  }));
  const notices = newFindings(view, cited, signed.seq).filter(({ data }) => data.code === "D-RETRACT").flatMap(({ ts, data }): Notice[] => {
    const about = { source: (data.target as { source: SourceId }).source, at: ts };
    return [...(data.verdict === "fail" ? [{ code: "source_retracted" as const, ...about }] : []), ...(data.flags.includes("correction") ? [{ code: "source_corrected" as const, ...about }] : [])];
  });
  // One work goes by several IDs, and a notice that is repeated is no news.
  return notices.filter(({ code, source }, i) => notices.findIndex((other) => other.code === code && view.canonical(other.source) === view.canonical(source)) === i);
}
