// SPDX-License-Identifier: AGPL-3.0-only

// Whether a quotation is made of whole sentences. A sentence that has lost its beginning or its end can say the opposite
// of what the source says, and nobody looks at a quotation again: its label rests on the characters alone. The segmenter
// may err when it cuts a passage, because the reader still has the rest. Here a sentence that is not certainly whole is
// none, and the author can paraphrase it, which somebody checks.

import type { TextStructure } from "@keraia/schema";
import { isSpace, slice, tidy } from "./text.ts";

/** How much text before a stop the patterns see. No pattern reaches that far. */
const REACH = 80;
/** How far back an open sentence is looked for: some pages. A page of the web has none, and may be as long as a book. */
const FAR = 20_000;
const STOP = /[.!?\u061f\u06d4\u0964\u0965\u3002\uff01\uff1f]$/u;
/** Behind these no space follows. */
const WIDE_STOP = /[\u3002\uff01\uff1f]$/u;
const CLOSER = "[)\\]\"'\\u2019\\u201d\\u00bb\\uff09\\u300d\\u300f\\u3011]";
/** Marks of footnotes and references that typesetting puts behind the full stop: "it wins.\u00b3 We", "it wins.[12] We". A comma only between two. */
const NOTE = "(?:[*\\u2020\\u2021\\u2070\\u00b9\\u00b2\\u00b3\\u2074-\\u2079\\u207b]|[,\\u2013](?=[*\\u2020\\u2021\\u2070\\u00b9\\u00b2\\u00b3\\u2074-\\u2079\\[])|\\[\\d{1,3}(?:\\s?[,;\\u2013-]\\s?\\d{1,3})*\\])";
const CLOSERS = new RegExp(`${CLOSER}+$`, "u");
const NOTES_BEFORE = new RegExp(`${NOTE}+$`, "u");
const NOTES_AFTER = new RegExp(`^${NOTE}+`, "u");

const FIGURE = "(?<=(?:^|[^\\p{L}])(?<!\\p{Nd}\\s?)(?:[Ee]q|[Ff]ig|FIG|[Ss]ect?|[Tt]ab)s?)\\.\\s+\\(?\\p{Nd}";
const WORK = "(?<=(?:^|[^\\p{L}])al)\\.\\s+(?:\\[\\p{Nd}|\\(?(?:19|20)\\p{Nd}{2}(?!\\p{Nd}))";

/** Stops that end no sentence, or where nobody can tell. */
const UNSURE: readonly RegExp[] = [
  // A letter, letters with points between them, and a word without a vowel, if it is no unit: "J.", "n!", "U.S.", "Ph.D.", "Dr.",
  // "bzw.", but not "5 ms.", "2.5 m/s.", "10 mg/kg."
  /(?:^|[\s([]|(?<!\p{Nd}\s?[\p{L}\u00b5]{1,3})\/)\p{L}[.!]$/u,
  /\p{L}\.\p{L}+\.$/u,
  /(?:^|(?<!\p{Nd})[\s([]|(?<!\p{Nd}\s?[\p{L}\u00b5]{1,3})\/)[B-DF-HJ-NP-TV-XZb-df-hj-np-tv-xz][b-df-hj-np-tv-xz]{1,4}\.$/u,
  /(?:^|[\s([/])(?:abb|al|algs?|app|approx|apr|assoc|aug|av|avg|ca|cf|chap|co|conf|corp|dec|defs?|dept|eds?|eq[ns]?s?|esp|est|etc|evtl|excl|ex|feb|figs?|gen|inc|incl|inkl|int|jan|jul|jun|kap|mar|max|min|nos?|nov|nr|oct|op|pp|proc|prof|props?|refs?|rep|resp|rev|secs?|sects?|sen|sep|sept|sog|suppl?|tabs?|univ|usw|var|ver|vols?|vs|др|им|пр|рис|см|стр|табл)\.$/iu,
  /(?:^|\s)(?:yahoo|jeopardy)!$/iu,
  // Words were left out: "[…]", "...", or the stop is a remark: "(?)"
  /(?:\.\.|\u2026)$/u,
  /[([][.!?\u2026]+$/u,
  // One word or a number is no sentence but a label of the next one, which can turn it round: "1.", "Hypothesis 2.", "Myth.", "No."
  // Not so the "5." of "Fig. 5." and "Eq. (5).", if it is not "5 sec. 5.", and the year or the number of a work behind "et al."
  new RegExp(`(?:^|\\n\\s*\\n\\s*|(?!${FIGURE}|${WORK})[.:;!?](?:${CLOSER}|${NOTE})*\\s+)[^\\s.]{0,30}(?:\\s\\d{1,3}\\p{L}?)?[.?!]$`, "u"),
];

/** Whether `[from, to)` consists of whole sentences of a text. */
export function isWhole(chars: readonly string[], structure: TextStructure, from: number, to: number): boolean {
  let [start, end] = [from, to];
  // Space at the edges would hide an empty line or a small letter from what follows.
  while (start < end && isSpace(chars[start])) start++;
  while (end > start && isSpace(chars[end - 1])) end--;
  if (start === end) return false;
  const notes = NOTES_AFTER.exec(slice(chars, end, end + REACH))?.[0].length ?? 0;
  return isBalanced(slice(chars, start, end)) && endsSentence(chars, end + notes) && beginsSentence(chars, structure, start);
}

const count = (text: string, signs: RegExp): number => text.match(signs)?.length ?? 0;

const [OPENING, CLOSING, QUOTING] = [/[([\uff08\u300c\u300e\u3010]/gu, /[)\]\uff09\u300d\u300f\u3011]/gu, /["\u201c\u201d\u201e\u201f\u00ab\u00bb]/gu];
/**
 * What opens or closes only on one side belongs to something longer: “Dense retrieval wins. It always did,” wrote the
 * vendor. Brackets are counted without their form, because of "[0, 1)". The marks of a list, "a)", fall victim to this.
 */
const isBalanced = (text: string): boolean => count(text, QUOTING) % 2 === 0 && count(text, OPENING) === count(text, CLOSING);

/** The letters of Georgian are small ones, because the language uses no others. */
const isSmall = (c: string | undefined): boolean => c !== undefined && /^(?!\p{Script=Georgian})\p{Ll}$/u.test(c);

/** Whether a sentence certainly ends before `at`. */
function endsSentence(chars: readonly string[], at: number): boolean {
  const before = slice(chars, Math.max(0, at - REACH), at).replace(NOTES_BEFORE, "").replace(CLOSERS, "");
  if (!STOP.test(before) || UNSURE.some((shape) => shape.test(before))) return false;
  if (at < chars.length && !isSpace(chars[at]) && !WIDE_STOP.test(before)) return false;
  let next = at;
  while (isSpace(chars[next])) next++;
  // "No. 5", "approx. 40". Behind an empty line stands the number of a heading.
  return !isSmall(chars[next]) && (isBreak(chars, at, next) || !/^\p{Nd}$/u.test(chars[next] ?? ""));
}

/** "In part A.", and not "by J." */
const LABEL = /\s(?!(?:and|as|by|for|from|in|of|or|that|to|with)\s)\p{Ll}+\s\p{Lu}\.$/u;
/** How many sentences end in a text, as far as that is certain: none behind an abbreviation or an initial. */
export const sentencesIn = (chars: readonly string[]): number =>
  chars.filter((c, i) => (STOP.test(c) || CLOSERS.test(c)) && !CLOSERS.test(chars[i + 1] ?? "") && (endsSentence(chars, i + 1) || LABEL.test(slice(chars, Math.max(0, i - REACH), i + 1)))).length;

/** Whether there is an empty line between two places with nothing but whitespace between them. */
const isBreak = (chars: readonly string[], from: number, to: number): boolean => chars.slice(from, to).filter((c) => c === "\n").length > 1;

function beginsSentence(chars: readonly string[], structure: TextStructure, start: number): boolean {
  if (isSmall(chars[start])) return false;
  let before = start;
  while (before > 0 && isSpace(chars[before - 1])) before--;
  if (before === 0 || structure.sections.some((section) => section.start === start) || isTitle(chars, structure, before)) return true;
  if (!endsSentence(chars, before)) return false;
  return !isBreak(chars, before, start) || isSettled(chars, structure, before, start);
}

/** Whether the text before `at` is the title of a section, which has no full stop. */
const isTitle = (chars: readonly string[], { sections }: TextStructure, at: number): boolean =>
  sections.some(({ start, label }) => start < at && at - start <= 2 * label.length + REACH && bare(slice(chars, start, at)) === bare(label));
const bare = (title: string): string => tidy(title).replace(/[\s.:\u2013\u2014-]+$/u, "");

/**
 * A page or a column can break off in the middle of a sentence, and notes, captions and tables then stand before its rest:
 * "We found no evidence that", a footnote, "BERT improves the results." So a paragraph begins with a sentence only if none
 * before it was left open, back to the last title, to a paragraph that goes on with a small letter and thereby closes
 * what was open, or to the beginning of the page before, and never further than `FAR`.
 */
function isSettled(chars: readonly string[], structure: TextStructure, at: number, start: number): boolean {
  const page = structure.pages.findIndex(([from, to]) => from <= start && start < to);
  const limit = Math.max(structure.pages[page - 1]?.[0] ?? 0, start - FAR);
  for (let end = at; end > limit; ) {
    if (isTitle(chars, structure, end)) return true;
    if (!endsSentence(chars, end)) return false;
    let from = end;
    let lines = 0;
    // `from` moves to the first sign behind the empty line.
    for (let i = end - 1; i >= 0 && lines < 2; i--) {
      if (chars[i] === "\n") lines++;
      else if (!isSpace(chars[i])) [from, lines] = [i, 0];
    }
    if (isSmall(chars[from])) return true;
    end = from;
    while (end > 0 && isSpace(chars[end - 1])) end--;
  }
  return true;
}

const anyOf = (words: string): string => `(?:${words.replaceAll(" ", "|")})(?!\\p{L})`;
/** Words that name nothing. */
const EMPTY = anyOf("a about according after all although among any are as at because before by can cannot could despite did do does during each even every few for found from had has have how i if in is know known many may might most must no none nor not of on one only perhaps should show since some though through to under unlike until was we were what when where whether which while who why will with without would");
/** Behind nothing but such words they mean something that was named before. "This paper" is the source itself, and "it is known that" and "both A and B" need nothing before them. */
const POINTERS = [
  anyOf("its they them their he him his she her these such neither therefore thus hence however"), "instead(?! of)(?!\\p{L})",
  `this(?! ${anyOf("article book chapter paper report research review study survey thesis trial work")})(?!\\p{L})`, `those(?! ${anyOf("in of that which who with without")})(?!\\p{L})`,
  `both(?! (?:[^\\s,;]+ ){1,4}and(?!\\p{L}))(?!\\p{L})`, `it(?! ${anyOf("is was has can may might must should would remains seems appears follows holds turns")}(?: (?!(?:the|an?) )\\p{L}+){0,4} ${anyOf("how that whether why")})(?!\\p{L})`,
].join("|");
const POINTS_BACK = new RegExp(`^(?:${anyOf("accordingly additionally also and but consequently conversely furthermore likewise moreover nevertheless nonetheless or otherwise similarly that then yet")}|so(?! far)(?!\\p{L})|(?:${EMPTY},? )*(?:${POINTERS}))`, "iu");

/** Whether a quotation begins with something from a sentence before it, which its reader does not see: "It outperforms all others", "However, the gain is small". */
export const pointsBack = (quote: string): boolean => POINTS_BACK.test(tidy(quote));
