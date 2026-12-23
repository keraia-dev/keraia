// SPDX-License-Identifier: AGPL-3.0-only

// The document kernel: `packages/kernel/src/document` against `Keraia/Model/{Anchor,Latex}.lean`.

import { locate } from "../../packages/kernel/src/document/anchor.ts";
import { UNICODE_LATEX, escapeLatex } from "../../packages/kernel/src/document/latex.ts";
import { WHITESPACE, insideWord } from "../../packages/kernel/src/document/text.ts";
import type { Anchor } from "../../packages/schema/src/index.ts";
import type { Operation, Random } from "./harness.ts";

/** Whole words that stand next to each other. Most cuts elsewhere split a word, and then there is nothing to find. */
function phraseOf(random: Random, text: readonly string[]): string {
  const words = text.join("").split(/\s+/u).filter(Boolean);
  const from = random.int(0, Math.max(0, words.length - 3));
  return words.slice(from, from + random.int(3, 5)).join(" ");
}

/** Words by which a place in the text can be found, in one part or two. The first part mostly stands before the second. */
export function anchorFor(random: Random, text: readonly string[]): { exact: string } | { start: string; end: string } {
  const words = (part: readonly string[]) => (random.next() < 0.6 ? phraseOf : pieceOf)(random, part);
  if (random.next() < 0.5) return { exact: words(text) };
  const cut = Math.floor(text.length * (0.4 + 0.4 * random.next()));
  const [start, end] = random.next() < 0.9 ? [text.slice(0, cut), text.slice(cut)] : [text, text];
  return { start: words(start), end: words(end) };
}

interface LocateInput { text: string; anchor: Anchor; inside: number[] }

/** The letters of one of them take two units of UTF-16 each. */
const WORDS = ["a", "aa", "the", "rate", "é", "𝒳𝒳𝒳𝒳𝒳𝒳𝒳", "non-", "9%", "12.5", "значит", "检索", "e\u0301", "\ufeff", "\u200b"];

/** Half of the passages use two words only, so that anchors fit in several places. An extractor may use only some of the spaces. */
export function passage(random: Random, spaces = WHITESPACE): string[] {
  const words = random.next() < 0.5 ? WORDS : [random.pick(WORDS), random.pick(WORDS)];
  const parts = Array.from({ length: random.int(4, 20) }, () => random.pick(words) + (random.next() < 0.85 ? random.pick([" ", " ", " ", "  ", random.pick(spaces), `\n${random.pick(spaces)}`]) : ""));
  return [...parts.join("").normalize("NFC")];
}

/** A piece of the text with other whitespace in it, sometimes with one character changed. */
function pieceOf(random: Random, text: readonly string[]): string {
  const start = random.int(0, Math.max(0, text.length - 6));
  const piece = text.slice(start, start + random.int(6, 24)).map((c) => (WHITESPACE.includes(c) ? random.pick([" ", "\n", "\u00a0 "]) : c));
  if (random.next() < 0.1 && piece.length > 0) piece[random.int(0, piece.length - 1)] = random.pick(["x", " ", "é"]);
  return `${random.pick(["", " "])}${piece.join("")}${random.pick(["", "\n"])}`.normalize("NFC");
}

interface EscapeInput { text: string; wrap: boolean; table: [string, string][] }

const SPECIAL = [..."{}\\$&#^_%"];
const NASTY = [...SPECIAL, "\\cite{x}", "\\", "^^5c", "%", "~", "--", "''", "``", "?`", ",,", '"', "i\u0302", "i\u030a", "j\u0301", "a\u0301\u0302", "q\u0301", "q\u0301\u0302", "x\u0328", "\u0301", "e", "o\u0328", "ß", "ı", "α", "≤", "″", "𝐀", "𝒳", "½", "²", "\u200b", "\u0001", "\u007f", "é", "Ắ", "ﬁ", "кот", "漢", "\u00a0", " ", "\n", "\u2028", "x", "Z", "9", ".", "-", "'"];

export const documentOperations: readonly Operation[] = [
  {
    name: "anchor.locate",
    generate: (random): LocateInput => {
      const text = passage(random);
      return { text: text.join(""), anchor: anchorFor(random, text), inside: Array.from({ length: text.length + 1 }, (_, at) => at).filter((at) => insideWord(text, at)) };
    },
    kernel: ({ text, anchor }: LocateInput) => locate([...text], anchor),
    outcome: (answer: { ok: boolean; reason?: string }, { anchor }: LocateInput) => (answer.ok ? ("exact" in anchor ? "one part" : "two parts") : answer.reason!),
    outcomes: ["one part", "two parts", "anchor_too_short", "anchor_not_found", "anchor_ambiguous", "anchor_splits_word"],
  },
  {
    // The table does not depend on the case: one is enough, but every run must look at it.
    name: "latex.table",
    generate: () => ({ table: [...UNICODE_LATEX] }),
    kernel: () => ({ ok: true, bad: [] }),
    outcome: (answer: { ok: boolean }) => (answer.ok ? "safe" : "unsafe"), outcomes: ["safe"], cases: 1,
  },
  {
    name: "latex.escape",
    generate: (random): EscapeInput => {
      const text = Array.from({ length: random.int(0, 14) }, () => (random.next() < 0.1 ? random.pick([...UNICODE_LATEX.keys()]) : random.pick(NASTY))).join("").normalize("NFC");
      const used = new Set([...SPECIAL, ...text]);
      return { text, wrap: random.next() < 0.3, table: [...UNICODE_LATEX].filter(([c]) => used.has(c)) };
    },
    kernel: ({ text, wrap }: EscapeInput) => escapeLatex(text, wrap).tex,
    outcome: (answer: string, { wrap }) => `${wrap ? "bib" : "tex"}${answer.includes("\\keraiaU") ? " with unknown characters" : ""}`,
    outcomes: ["tex", "tex with unknown characters", "bib", "bib with unknown characters"],
  },
];
