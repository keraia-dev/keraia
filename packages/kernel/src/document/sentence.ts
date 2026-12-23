// SPDX-License-Identifier: AGPL-3.0-only

import type { Ulid } from "@keraia/schema";
import { occurrences } from "./anchor.ts";
import { flatten } from "./fold.ts";
import type { ClaimContent } from "./state.ts";
import { collapse, insideWord, isSpace, tidy } from "./text.ts";

/** Stands for a citation, a quotation or a value that could not be found. */
const OBJECT = "\ufffc";

export interface Part { start: number; end: number }

/** A claim as its reader sees it, with the places of what the author typed and of what the kernel inserted. */
export interface Sentence {
  chars: string[];
  typed: Part[];
  values: (Part & { evidence: Ulid })[];
}

export function composeSentence({ ir, evidence }: Pick<ClaimContent, "ir" | "evidence">): Sentence {
  const sentence: Sentence = { chars: [], typed: [], values: [] };
  const quotes = new Map(evidence.map(({ id, quote }) => [id, quote]));
  for (const node of ir) {
    const start = sentence.chars.length;
    const value = node.t === "value" ? quotes.get(node.evidence) : undefined;
    const text = node.t === "text" ? node.s : node.t === "absence" ? node.topic : (value ?? OBJECT);
    for (const c of text) sentence.chars.push(c);
    const end = sentence.chars.length;
    if (node.t === "text" || node.t === "absence") sentence.typed.push({ start, end });
    else if (node.t === "value" && value !== undefined) sentence.values.push({ start, end, evidence: node.evidence });
  }
  return sentence;
}

/** A claim as whoever judges it is asked about it: its words and what was inserted, without the marks of citations. */
export function statementOf({ ir, evidence }: Pick<ClaimContent, "ir" | "evidence">): string {
  const quotes = new Map(evidence.map(({ id, quote = "" }) => [id, quote]));
  const text = ir.map((node) => (node.t === "text" ? node.s : node.t === "absence" ? node.topic : node.t === "cite" ? "" : quotes.get(node.evidence)!)).join("");
  // A quotation ends with the full stop of its source, and the line may have one of its own behind it.
  return tidy(text).replaceAll(/ (?=[.,;:](?: |$))/g, "").replace(/(?<!\.)([.!?])\.$/, "$1");
}
/** The same statement with other signs and capitals has the same bare words. */
export const bareWords = (content: Pick<ClaimContent, "ir" | "evidence">): string => flatten([...statementOf(content)]).toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Hides the terms of the glossary where they stand whole: "GPT-4" covers "GPT-4-based" and "GPT-4's", but not "GPT-4.5", "GPT-4o" or "GPT-4%". */
export function maskTerms(chars: readonly string[], terms: readonly string[]): string[] {
  const masked = [...chars];
  const { chars: shown, at } = collapse(chars);
  // What follows after a space is no part of the name, even if it could be a unit: "GPT-4 points out".
  const whole = (place: number) => isSpace(chars[place - 1]) || isSpace(chars[place]) || !insideWord(chars, place, false);
  for (const term of terms.map((term) => [...tidy(term)])) for (const i of occurrences(shown, term)) {
    const [start, end] = [at[i]!, at[i + term.length - 1]! + 1];
    if (whole(start) && whole(end)) masked.fill(OBJECT, start, end);
  }
  return masked;
}
