// SPDX-License-Identifier: AGPL-3.0-only

// From the answer of a verifier to a verdict. A pass needs an answer that is complete, agrees with itself and names words
// that stand in the passage. Everything else is a failure of the claim or no verdict (AUDIT-06). That an answer is exactly
// one JSON object without repeated keys is checked where it is read (packages/providers).

import { locate } from "@keraia/kernel/document";
import { type CheckReason, OneOf, type Policy, type Probability, Strict, SupportIssue, TextQuoteSelector, type Verdict } from "@keraia/schema";
import { compareProbabilities } from "./interval.ts";
import type { Question } from "./question.ts";

export type Judgement =
  & { readonly issue?: SupportIssue; readonly score?: Probability }
  & ({ readonly verdict: "pass" } | { readonly verdict: Exclude<Verdict, "pass">; readonly reason: CheckReason });

/** In the order in which the model has to think: first the evidence, last the verdict. */
export const ANSWER = Strict({
  anchor: TextQuoteSelector.properties.exact,
  strength: OneOf("same", "weaker", "stronger", "unrelated"),
  issue: SupportIssue,
  verdict: OneOf("supported", "partially_supported", "not_supported", "cannot_determine"),
});
export type Answer = typeof ANSWER.static;
/** Its name is part of the request, so it is part of the question. */
export const OUTPUT = { name: "support", schema: ANSWER } as const;

export function judge({ anchor, strength, issue, verdict }: Answer, { passages }: Pick<Question, "passages">): Judgement {
  const found = issue === "none" ? {} : { issue };
  if (verdict === "cannot_determine") return { verdict: "inconclusive", reason: "cannot_determine", ...found };
  if (verdict !== "supported") return { verdict: "fail", reason: verdict, ...found };
  // "Supported, but the number is wrong" and "supported, but stronger" say two things.
  if (issue !== "none" || strength === "stronger" || strength === "unrelated") return { verdict: "inconclusive", reason: "cannot_determine", ...found };
  const places = passages.map(({ text }) => locate(text, { exact: anchor }));
  // That the words stand there twice does not matter: the verifier has read them.
  if (places.some((place) => place.ok || place.reason === "anchor_ambiguous")) return { verdict: "pass", issue };
  const missing = places.flatMap((place) => (place.ok ? [] : [place.reason]));
  // Of several passages, one may hold the words in a form that does not count; that says more than that the others lack them.
  return { verdict: "inconclusive", reason: missing.find((reason) => reason !== "anchor_not_found") ?? "anchor_not_found" };
}

/** A small model gives a probability; the policy says what it means. Each limit belongs to its own side. */
export function judgeScore(score: Probability, { pass_at, fail_at }: Policy["support"]["minicheck"]): Judgement {
  if (compareProbabilities(score, pass_at) >= 0) return { verdict: "pass", score };
  return compareProbabilities(score, fail_at) <= 0 ? { verdict: "fail", reason: "below_threshold", score } : { verdict: "inconclusive", reason: "between_thresholds", score };
}
