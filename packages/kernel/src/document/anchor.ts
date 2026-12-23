// SPDX-License-Identifier: AGPL-3.0-only

import type { Anchor, CheckReason, Span } from "@keraia/schema";
import { collapse, insideWord, tidy } from "./text.ts";

export type Located = { ok: true; span: Span } | { ok: false; reason: CheckReason };

const MIN_WORDS = 3;
const MIN_CHARS = 15;

/**
 * Finds the place an anchor points at, as offsets into `text` (code points, NFC).
 *
 * The anchor has to be in the text literally: only runs of whitespace compare equal to one space.
 * It has to fit exactly once and must not cut a word, so there is never a choice to be made.
 */
export function locate(text: readonly string[], anchor: Anchor): Located {
  const parts = ("exact" in anchor ? [anchor.exact] : [anchor.start, anchor.end]).map((part) => [...tidy(part)]);
  if (parts.some((part) => part.length < MIN_CHARS && part.filter((c) => c === " ").length < MIN_WORDS - 1)) return { ok: false, reason: "anchor_too_short" };
  const { chars, at } = collapse(text);

  const [first, last] = parts as [string[], string[]?];
  const places = occurrences(chars, first);
  if (places.length !== 1) return { ok: false, reason: places.length === 0 ? "anchor_not_found" : "anchor_ambiguous" };
  const from = places[0]!;
  let to = from + first.length;
  if (last) {
    const [end] = occurrences(chars, last, to);
    if (end === undefined) return { ok: false, reason: "anchor_not_found" };
    if (insideWord(text, at[end]!)) return { ok: false, reason: "anchor_splits_word" };
    to = end + last.length;
  }
  const span = { start: at[from]!, end: at[to - 1]! + 1 };
  if (insideWord(text, span.start) || insideWord(text, span.end)) return { ok: false, reason: "anchor_splits_word" };
  // The inner edge of the first part is checked too: "significant" must not open a quotation of "significantly".
  if (last && insideWord(text, at[from + first.length - 1]! + 1)) return { ok: false, reason: "anchor_splits_word" };
  return { ok: true, span };
}

/** Every position where `part` begins, overlapping ones included. */
export function occurrences(chars: readonly string[], part: readonly string[], from = 0): number[] {
  const found: number[] = [];
  for (let i = from; i + part.length <= chars.length; i++) if (part.every((c, k) => chars[i + k] === c)) found.push(i);
  return found;
}
