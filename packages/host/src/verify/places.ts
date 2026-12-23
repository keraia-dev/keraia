// SPDX-License-Identifier: AGPL-3.0-only

// What a number of a text belongs to: who has it, under which limit, and what it counts. "DPR reaches 63.1% on NQ and 79.4%
// on TriviaQA" gives 79.4% to another set. So "DPR reaches 79.4% on NQ" is wrong for certain, but "DPR reaches 79.4%" is
// not, although 63.1% was meant. Without grammar this finds few places, and where it finds none, no probe is made.

import { type NumberToken, numberTokens, valueOf } from "@keraia/kernel/document";

/** Plain numerals. Version numbers, names and words are left alone. */
const PLAIN = /^-?\d[\d.,]*[KMBT]?$/;
export const plainNumbers = (chars: readonly string[]): NumberToken[] => numberTokens(chars).filter(({ text }) => PLAIN.test(text) && valueOf(text) !== null);
export function sameValue(a: string, b: string): boolean {
  const [x, y] = [valueOf(a), valueOf(b)];
  return x !== null && y !== null && x[0] === y[0] && x[1] === y[1];
}

export interface Place {
  readonly token: NumberToken;
  readonly sentence: number;
  /** Who has the number; `pointer` if only "it" or "both" stands there. */
  readonly who: ReadonlySet<string> | "pointer" | undefined;
  /** What is named after "on", "for", "in" and the like. */
  readonly limits: ReadonlyMap<string, ReadonlySet<string>>;
  /** "precision" in "a precision of 9%", "recall" in "recall by 9 points". */
  readonly head: string | undefined;
  /** "layers" in "12 layers". */
  readonly counted: string | undefined;
  /** What stands between the number before and this one. */
  readonly before: string;
  /** A number that says how much, and not the name of something, a year, a label, a bound or an end of a range. */
  readonly isAmount: boolean;
  /** The 8 of "6 of 8": what is put in the place of the 6 must not be more. */
  readonly outOf: number | undefined;
}

const LIMIT = "on|in|for|among|of|at|with|without|under|during|after|before|within|across";
/** Between two numbers, the last of these divides what belongs to the first from what belongs to the second. */
const JOINT = /[,;:]\s|\s(?:and|but|or|while|whereas|versus|vs\.?|than|against|compared (?:with|to))(?=\s)/gi;
const HOLDS = /\b(?:is|are|was|were|has|have|had|(?:reach|achiev|attain|obtain|scor|gain|get|giv|tak|need|requir|cost|rise|fall|grow|drop|increas|decreas|improv|reduc|lower|rais|contain|cover|yield|last|weigh|compris|includ|answer|solv|los|win|mak|produc|spend|pay|earn|sav|keep|hold|show|us|miss|invent|agree|shorten|delay|cool|swing)(?:e|es|s|ed|ing)?|got|gave|took|rose|fell|grew|lost|won|made|spent|paid|kept|held|found|laid|swam|ran|took|told|sold|bought|\p{L}{3,}ed)\b/giu;
const POINTER = /^(?:it|they|this|that|these|those|both|each|all|which|who|we|same|others?|latter|former|one|ones|respectively)$/i;
/** "This accuracy" is the one that was spoken of before, so what follows may belong to the same thing. */
const POINTING = /^(?:this|that|these|those|its|their|his|her|such|same|both|each|all)$/i;
const DETERMINER = /^(?:an?|the|this|that|these|those|our|their|its|his|her|no|every|each|both|all|some)$/i;
const EMPTY = new Set("a an the and or but of to in on for at by with from as is are was were be been it its this that these those their our we than then only about nearly almost also still even up down over under least most more less just around roughly approximately some all each both no not".split(" "));

const wordsOf = (text: string): string[] => text.match(/[\p{L}\p{N}][\p{L}\p{N}.-]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu) ?? [];
const isName = (word: string): boolean => /.\p{Lu}|\p{L}-?\d|^\p{Lu}/u.test(word);
/** Words that name something, in a form in which "system" and "systems" are equal. */
export const named = (text: string): ReadonlySet<string> => new Set(wordsOf(text).map((word) => word.toLowerCase()).filter((word) => !EMPTY.has(word) && !/^[\d.,-]+$/.test(word)).map((word) => word.replace(/(?<=\p{L}{3})(?:es|s)$/u, "")));
const isPartOf = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size > 0 && [...a].every((word) => b.has(word));
/** "The model" and "the large model" may be one thing. */
const isSame = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => isPartOf(a, b) || isPartOf(b, a);
/** "The small model" and "the large model" are two: each has a word that the other lacks. */
const isOther = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size > 0 && b.size > 0 && !isSame(a, b);

const PREPOSITION = /^(?:by|in|on|of|at|to|from|for|with|without|under|during|after|before|within|across|among|about|only|nearly|then|only|and|or|but)$/i;
/** The words before the verb. Behind an "and" the verb may be missing: "the large model made 14 errors and the small one 5". */
function whoIn(left: string, isBehind: boolean): Place["who"] {
  const verb = [...left.matchAll(HOLDS)].at(-1);
  const words = wordsOf((verb ? left.slice(0, verb.index) : left).split(/[,;:]\s/).at(-1)!);
  // "And crowd workers on 78%": the preposition belongs to the verb that is not repeated.
  if (!verb && words.length > 1 && PREPOSITION.test(words.at(-1)!)) words.pop();
  const last = words.at(-1);
  if (last === undefined || (!verb && (!isBehind || PREPOSITION.test(words[0]!) || PREPOSITION.test(last)))) return undefined;
  if (POINTER.test(last) || words.some((word) => POINTING.test(word))) return "pointer";
  // Of a long beginning only the end belongs to the verb: back to the last article, or the names there.
  const article = words.findLastIndex((word) => DETERMINER.test(word));
  const from = words.length <= 7 ? 0 : isName(last) ? words.findLastIndex((word) => !isName(word)) + 1 : article >= words.length - 5 ? Math.max(article, 0) : words.length - 2;
  const names = named(words.slice(from).join(" "));
  return names.size > 0 ? names : undefined;
}

function limitsIn(text: string): Map<string, ReadonlySet<string>> {
  const found = new Map<string, ReadonlySet<string>>();
  for (const [, word, object] of text.matchAll(new RegExp(`(?<![\\p{L}-])(${LIMIT})\\s((?:(?!(?:${LIMIT}|by|from|to|and|while|whereas)\\s)[^\\s,;:()]+\\s?){1,5})`, "giu"))) {
    const words = named(object!);
    if (words.size > 0) found.set(word!.toLowerCase(), new Set([...(found.get(word!.toLowerCase()) ?? []), ...words]));
  }
  return found;
}

/** `NGC 4535`, `Phase 2` and `January 7` are names. With a unit or a decimal point it is an amount after all: `DPR 63.1%`. */
const LABEL = /(?:\p{Lu}[\p{L}\p{N}.-]*|\b(?:no|nos|fig|table|section|version|level|step|stage|phase|grade|type|group|model|part|day|week|month|year|question|study|experiment|appendix)s?)\.?\s$/u;
/** "With large probability 9" has the number of a reference. An amount without a unit follows a verb, a preposition or a comma. */
const LEADS = /(?:^|\(|,\s|\b(?:by|in|on|of|at|to|from|for|with|about|only|nearly|and|versus|vs\.|than|was|were|is|are|has|have|had|reached|scored|got|\p{L}{3,}ed|\p{L}{3,}s)\s)$/iu;
const RANGE = /^\s?(?:[-\u2013\u2014]|to|and)\s?$/;
/** What is over 90% is over 73% as well, and what lies within 2 km lies within 7. */
const BOUND = /\b(?:over|above|below|under|within|beyond|than|at (?:least|most|best|worst)|up to|exceed\p{L}*|(?:minimum|maximum) of|as (?:many|much|few|little|high|low) as|top|bottom)\s(?:an? |the )?(?:\p{L}+ of )?(?:about |only )?$/iu;
/** A 90% interval says how certain something is. What it rules out, an 80% interval rules out, too. */
const CERTAINTY = /^\s?%?\s?(?:CIs?\b|confidence|credible|intervals?|limits|level|power|[x\u00d7]\s?\d)/i;

/** Every plain number of a text with what belongs to it. */
export function placesOf(chars: readonly string[]): Place[] {
  const tokens = plainNumbers(chars);
  const text = (from: number, to: number) => chars.slice(from, to).join("").replaceAll(/\s+/g, " ");
  // Offsets count code points, so ends of sentences are looked for in the array.
  const ends = chars.flatMap((c, i) => (/[.!?]/.test(c) && /\s/.test(chars[i + 1] ?? " ") && /^\s*(?:[\p{Lu}(]|$)/u.test(chars.slice(i + 1, i + 6).join("")) ? [i + 1] : []));
  const sentenceAt = (at: number) => { const next = ends.findIndex((end) => end > at); return next < 0 ? ends.length : next; };
  return tokens.map((token, i): Place => {
    const sentence = sentenceAt(token.start);
    const [from, to] = [sentence === 0 ? 0 : ends[sentence - 1]!, ends[sentence] ?? chars.length];
    const [previous, next] = [tokens[i - 1], tokens[i + 1]].map((other) => (other && sentenceAt(other.start) === sentence ? other : undefined));
    const cut = (stretch: string, side: "left" | "right"): string => {
      const joint = [...stretch.matchAll(JOINT)].at(side === "left" ? -1 : next ? -1 : 0);
      return joint ? (side === "left" ? stretch.slice(joint.index + joint[0].length) : stretch.slice(0, joint.index)) : side === "left" && previous ? "" : stretch;
    };
    const before = text(previous ? previous.to : from, token.from);
    const left = previous ? cut(before, "left") : before;
    const right = cut(text(token.to, next ? next.from : to), "right");
    const outOf = next && /^\s(?:out )?of (?:the )?$/.test(text(token.to, next.from)) ? sizeOf(next.text) : undefined;
    const limits = limitsIn(left);
    for (const [word, words] of limitsIn(right)) limits.set(word, new Set([...(limits.get(word) ?? []), ...words]));
    const isRange = (stretch: string | undefined) => stretch !== undefined && RANGE.test(stretch);
    const isYear = token.unit === null && /^(?:1[5-9]|20)\d\d$/.test(token.text);
    const after = text(token.to, next ? next.from : to);
    const isFree = /^(?:|[\s(])$/.test(chars[token.from - 1] ?? "") && /^(?:|[\s.,;:)])$/.test(chars[token.to] ?? "") && !/[=<>~\u2248^_@/]\s?$/.test(before) && !/^[+\u2212-]/.test(text(token.start, token.end)) && !CERTAINTY.test(after);
    const counted = token.unit === null ? /^\s?-?(\p{Ll}{3,})/u.exec(right)?.[1] : undefined;
    return {
      token, sentence, limits, before, outOf,
      isAmount: isFree && !isYear && !isRange(previous && before) && !isRange(next && text(token.to, next.from)) && !BOUND.test(before) && (token.unit !== null || /\d\d|\.\d\d/.test(token.text) && token.text.includes(".") || (!LABEL.test(before) && (counted !== undefined || LEADS.test(before)))),
      who: whoIn(left.trim(), previous !== undefined),
      head: /([\p{L}-]{3,})\s(?:of|by|at)\s(?:(?:about|only|nearly|up to)\s)?$/iu.exec(left)?.[1]?.toLowerCase(),
      counted,
    };
  });
}

const sizeOf = (text: string): number => Math.abs(Number(text.replaceAll(",", "").replace(/[KMBT]$/, "")));
/** Whether a number could stand at the place of another one without looking absurd, so that nobody notices it who has not read the passage. */
export function fits({ token: a }: Place, { token: b, outOf }: Place): boolean {
  const [x, y] = [sizeOf(a.text), sizeOf(b.text)];
  // "By 1 days" and "by 3 day" show the error by their form.
  if (a.unit !== "%" && (x === 1) !== (y === 1)) return false;
  return a.unit === b.unit && a.text.includes(".") === b.text.includes(".") && /[KMBT]$/.test(a.text) === /[KMBT]$/.test(b.text) && x <= 10 * y && y <= 10 * x && (outOf === undefined || x <= outOf);
}

const CONTRAST = /\b(?:while|whereas|compared (?:with|to)|versus|vs|instead of)\b/i;

/** Whether two numbers of one sentence are given to different things, so that they cannot change places. */
export function isApart(a: Place, b: Place): boolean {
  if (typeof a.who === "object" && typeof b.who === "object" && isOther(a.who, b.who)) return true;
  for (const [word, words] of a.limits) if (b.limits.has(word) && isOther(words, b.limits.get(word)!)) return true;
  if (a.head !== undefined && b.head !== undefined && a.head !== b.head) return true;
  return a.counted !== undefined && b.counted !== undefined && isOther(named(a.counted), named(b.counted));
}

/**
 * Whether the number at `other` belongs to something else than the statement speaks of. Its own number stands at `own` in the
 * same passage, and has there what the statement says of it; where `other` has the same sort of thing, it is another one.
 */
export function belongsElsewhere(claim: Place, own: Place, other: Place): boolean {
  const same = (a: ReadonlySet<string> | undefined, b: ReadonlySet<string> | undefined) => a !== undefined && b !== undefined && isSame(a, b);
  if (typeof claim.who === "object" && typeof other.who === "object" && isOther(claim.who, other.who)) {
    if (typeof own.who === "object" ? isSame(claim.who, own.who) && isOther(own.who, other.who) : own.sentence === other.sentence && CONTRAST.test((own.token.start < other.token.start ? other : own).before)) return true;
  }
  // "It reaches 63% while BM25 reaches 69%": whoever "it" is, it is not the one that is named behind the "while".
  if (other.who === "pointer" && typeof claim.who === "object" && typeof own.who === "object" && isSame(claim.who, own.who) && own.sentence === other.sentence && other.token.start < own.token.start && CONTRAST.test(own.before)) return true;
  for (const [word, words] of claim.limits) if (same(words, own.limits.get(word)) && other.limits.has(word) && isOther(words, other.limits.get(word)!) && isOther(own.limits.get(word)!, other.limits.get(word)!)) return true;
  if (claim.head !== undefined && claim.head === own.head && other.head !== undefined && other.head !== own.head) return true;
  return own.sentence === other.sentence && claim.counted !== undefined && same(named(claim.counted), own.counted === undefined ? undefined : named(own.counted)) && other.counted !== undefined && isOther(named(claim.counted), named(other.counted));
}
