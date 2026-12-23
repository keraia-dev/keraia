// SPDX-License-Identifier: AGPL-3.0-only

import type { ClaimRef } from "@keraia/schema";
import { evidenceNumbers } from "./checks.ts";
import { compareNumbers, numberRows, numberTokens } from "./numbers.ts";
import { composeSentence, maskTerms } from "./sentence.ts";
import type { ClaimVersion } from "./state.ts";
import type { DocumentView } from "./view.ts";

/**
 * The terms of the glossary in force that exempted a number in these claims, each with those claims (EVENTS.md, "When a
 * term exempted a number"). For the statement under a release, and for `verify`, which computes it again.
 */
export function glossaryTerms(view: DocumentView, claims: Iterable<ClaimVersion>): { term: string; claims: ClaimRef[] }[] {
  const terms = view.glossary;
  const found = new Map<string, ClaimRef[]>();
  for (const { claim, version, seq, content } of claims) {
    const { chars, values } = composeSentence(content);
    const tokens = numberTokens(chars);
    // What a value contains was cut out of the source, so no term had to exempt it.
    const typed = [...tokens, ...numberRows(chars, tokens)].filter(({ from, to }) => !values.some(({ start, end }) => start <= from && to <= end));
    const refused = content.kind === "authorial" ? typed : compareNumbers(typed, evidenceNumbers(view, content, seq)).map(({ token }) => token);
    if (refused.length === 0) continue;
    // Each term alone: of two that cover the same number neither may hide the other.
    for (const term of terms) {
      const masked = maskTerms(chars, [term]);
      if (refused.some(({ start, end }) => chars.slice(start, end).some((c, i) => masked[start + i] !== c))) found.set(term, [...(found.get(term) ?? []), { claim, version }]);
    }
  }
  return [...found].map(([term, claims]) => ({ term, claims }));
}
