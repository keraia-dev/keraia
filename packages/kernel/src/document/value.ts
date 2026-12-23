// SPDX-License-Identifier: AGPL-3.0-only

import type { Anchor, Span } from "@keraia/schema";
import { type Located, locate, occurrences } from "./anchor.ts";
import { type NumberToken, valueOf } from "./numbers.ts";
import { collapse, insideWord, slice, tidy } from "./text.ts";

/** What may stand between the numbers of one value: "9%-19%", "0.85 ± 0.02", "3 × 3", "9 to 19". */
const CONNECTOR = /^(?:[-–—−±/×x·:]|to|and)?$/u;

/**
 * Finds the number a value marker points at (CM.md). The value has to be a whole number expression: with its
 * sign, unit, magnitude and a `<` or `≈` before it. So "9" cannot be taken out of "19%", nor "5" out of "≤ 5 ms".
 * It must be the only such expression in the fragment, or in the part of it that `within` names.
 */
export function locateValue(chars: readonly string[], all: readonly NumberToken[], value: string, within?: Anchor): Located {
  const wanted = tidy(value);
  // Names such as BM25, and what stands before a percent sign without being a number, are compared but not inserted.
  const tokens = all.filter(({ text }) => /^[-\d.^_]/.test(text) || valueOf(text) !== null);
  if (!/\p{N}/u.test(wanted) && !tokens.some((token) => tidy(slice(chars, token.from, token.to)) === wanted)) return { ok: false, reason: "not_a_number" };
  const place = within && locate(chars, within);
  if (place && !place.ok) return place;
  const { start: from, end: to } = place?.span ?? { start: 0, end: chars.length };

  const { chars: shown, at } = collapse(chars.slice(from, to));
  const places = occurrences(shown, [...wanted]).map((i): Span => ({ start: from + at[i]!, end: from + at[i + [...wanted].length - 1]! + 1 }));
  const whole = places.filter(({ start, end }) => {
    const parts = tokens.filter((token) => token.from >= start && token.to <= end);
    return parts[0]?.from === start && parts.at(-1)!.to === end && !insideWord(chars, start) && !insideWord(chars, end)
      && parts.every((part, i) => i === 0 || CONNECTOR.test(tidy(slice(chars, parts[i - 1]!.to, part.from))));
  });
  if (whole.length === 1) return { ok: true, span: whole[0]! };
  return { ok: false, reason: whole.length > 1 ? "anchor_ambiguous" : places.length > 0 ? "incomplete_number" : "anchor_not_found" };
}
