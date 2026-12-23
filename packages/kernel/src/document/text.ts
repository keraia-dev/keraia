// SPDX-License-Identifier: AGPL-3.0-only

// Text as arrays of code points: every offset in the ledger counts code points, while a string of
// JavaScript counts UTF-16 units. All rules here are spelled out, because `\s`, `\w` and `trim`
// differ between languages and a second implementation has to reach the same verdicts.

import { isSpace, visible } from "./fold.ts";
import { numberTokens } from "./numbers.ts";

export { WHITESPACE, isSpace } from "./fold.ts";

export const slice = (chars: readonly string[], from: number, to: number): string => chars.slice(from, to).join("");

/** Characters with every run of whitespace turned into one space; `at[i]` is where `chars[i]` began. */
export interface Collapsed { chars: string[]; at: number[] }

export function collapse(source: readonly string[]): Collapsed {
  const at = visible(source);
  return { chars: at.map((i) => (isSpace(source[i]) ? " " : source[i]!)), at };
}

/** First and last position that is not whitespace, as a half-open range; empty if there is none. */
export function trimmed(chars: readonly string[], from = 0, to = chars.length): [from: number, to: number] {
  while (from < to && isSpace(chars[from])) from++;
  while (to > from && isSpace(chars[to - 1])) to--;
  return [from, to];
}

/** NFC, one space for every run of whitespace, none at the ends: the form in which anchors are compared. */
export function tidy(text: string): string {
  const { chars } = collapse([...text.normalize("NFC")]);
  return slice(chars, ...trimmed(chars));
}

const MARK = /^\p{M}$/u;
const WORD = /^[\p{L}\p{M}\p{N}]$/u;
/** Scripts written without spaces between words. */
const UNSPACED = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]$/u;
const HYPHENS = "-\u2010\u2011";

const is = (pattern: RegExp, c: string | undefined): c is string => c !== undefined && pattern.test(c);
const among = (set: string, c: string | undefined): boolean => c !== undefined && set.includes(c);

/** Positions inside the numbers of a text. */
const inner = new WeakMap<readonly string[], Set<number>>();

/**
 * Would a cut at `at` fall inside a word or a number? Such a cut can reverse the meaning:
 * "supervised" out of "unsupervised", "significant" out of "non-significant", "9%" out of "19%",
 * "3 of them" out of "2/3 of them", "10" out of "10 000", "5" out of "5 million", "3" out of "-3".
 * With `compounds` the parts of a word with a hyphen or an apostrophe belong together, too.
 */
export function insideWord(chars: readonly string[], at: number, compounds = true): boolean {
  const before = chars[at - 1];
  const after = chars[at];
  if (before === undefined || after === undefined) return false;
  if (is(MARK, after)) return true;
  if (!inner.has(chars)) {
    const tokens = numberTokens(chars);
    inner.set(chars, new Set(tokens.flatMap(({ from, to }) => Array.from({ length: to - from - 1 }, (_, i) => from + 1 + i))));
    // The last number of a range stands on its own: "10 ms" out of "5 to 10 ms".
    for (const { from } of tokens) inner.get(chars)!.delete(from);
  }
  if (inner.get(chars)!.has(at)) return true;
  if (is(UNSPACED, before) || is(UNSPACED, after)) return false;
  return (is(WORD, before) && is(WORD, after)) || (compounds && (joins(before, after, chars[at + 1]) || joins(chars[at - 2], before, after)));
}

function joins(left: string | undefined, joiner: string, right: string | undefined): boolean {
  if (!is(WORD, left) || !is(WORD, right)) return false;
  const digits = is(/^\p{Nd}$/u, left) && is(/^\p{Nd}$/u, right);
  return digits ? among(".,", joiner) : among(`${HYPHENS}'\u2019`, joiner);
}
