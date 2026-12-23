// SPDX-License-Identifier: AGPL-3.0-only

import { wordsOf } from "@keraia/kernel/registry";
import type { SourceId } from "@keraia/schema";

export interface IndexedFragment { fragment: string; source: SourceId; text: string }
export interface Hit { fragment: string; source: SourceId; score: number }

/** The usual constants of BM25. */
const K1 = 1.2;
const B = 0.75;

/** English plurals; anything more would need to know the language. Chinese and Japanese do not separate words, so there every two neighbouring characters are one. */
const termsOf = (text: string): string[] => wordsOf(text).flatMap((word) => (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word)
  ? [...word].map((char, i, all) => char + (all[i + 1] ?? "")).slice(0, Math.max(1, [...word].length - 1)) : word.replace(/ies$/, "y").replace(/(?<=\p{L}{2}[^\Wsu])s$/u, "")));

/**
 * Full-text search over the fragments that were read, for the `find` tool. It lives in memory and
 * is rebuilt from the ledger; a few hundred papers take well under a second. No check uses it.
 */
export class FragmentIndex {
  readonly #postings = new Map<string, Map<string, number>>();
  readonly #fragments = new Map<string, { source: SourceId; length: number }>();
  #words = 0;

  add({ fragment, source, text }: IndexedFragment): void {
    if (this.#fragments.has(fragment)) return;
    const words = termsOf(text);
    this.#fragments.set(fragment, { source, length: words.length });
    this.#words += words.length;
    for (const word of words) {
      const places = this.#postings.get(word) ?? new Map<string, number>();
      this.#postings.set(word, places.set(fragment, (places.get(fragment) ?? 0) + 1));
    }
  }

  find(query: string, { sources, limit = 10 }: { sources?: readonly SourceId[]; limit?: number } = {}): Hit[] {
    const scores = new Map<string, number>();
    const [count, average] = [this.#fragments.size, this.#words / this.#fragments.size];
    for (const word of new Set(termsOf(query))) {
      const places = this.#postings.get(word) ?? new Map<string, number>();
      const weight = Math.log(1 + (count - places.size + 0.5) / (places.size + 0.5));
      for (const [fragment, times] of places) {
        const { length } = this.#fragments.get(fragment)!;
        scores.set(fragment, (scores.get(fragment) ?? 0) + (weight * times * (K1 + 1)) / (times + K1 * (1 - B + (B * length) / average)));
      }
    }
    // Rounded, because the last digits of a logarithm depend on the JavaScript engine.
    return [...scores].map(([fragment, score]) => ({ fragment, source: this.#fragments.get(fragment)!.source, score: Math.round(score * 1e6) / 1e6 }))
      .filter(({ source }) => sources === undefined || sources.includes(source))
      .sort((a, b) => b.score - a.score || (a.fragment < b.fragment ? -1 : 1)).slice(0, limit);
  }
}
