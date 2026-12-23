// SPDX-License-Identifier: AGPL-3.0-only

// Numbers in text, algorithm `D-NUM@1`. The same function reads the sentence of a model and the
// fragment it is compared with. CM.md describes the rules for a second implementation.

import type { CheckReason } from "@keraia/schema";
import { flatten, visible } from "./fold.ts";
import { CURRENCY_BEFORE, currencyOf, matchAt, unitAt } from "./units.ts";

export interface NumberToken {
  /** Canonical spelling: `9`, `1,000`, `3.2e-5`, `175B`, `2/3`, `twenty five`, `half million`, `XIX`. */
  text: string;
  /** Canonical unit of the dictionary, or null. */
  unit: string | null;
  /** The numeral itself, without currency and unit. */
  start: number;
  end: number;
  /** The least that may stand alone: with `<`, `≈` and the like, the currency and the unit. */
  from: number;
  to: number;
}

const BEFORE = "(?<![\\p{L}\\p{N}])";
const AFTER = "(?![\\p{L}\\p{N}])";
const sticky = (source: string, flags = "") => new RegExp(source, `uy${flags}`);

const POSSIBLE_START = /[\d.+%‰⁰¹²³⁴-⁹⁺⁻₀-₉₊₋¼-¾⅐-⅞↉–-]|(?<![\p{L}\p{N}])\p{L}/gu;
/** Only a minus may stand apart from its number: a dash with spaces around is punctuation, and `x <- 4` is an arrow. */
const SIGN = sticky("(?<=^|[\\s(\\[=:,])-(?=\\s?[$€£¥]?\\s?\\.?\\d)|(?<=^|[\\s(\\[=:,<>≤≥≈~∼±≲≳≪≫])[-–+](?=[$€£¥]?\\.?\\d)");
const CURRENCY = sticky("\\s?(?:US)?[$€£¥]\\s?(?=\\.?\\d)");
/** `10 000` with plain spaces, and `10, 000`, as LaTeX sets `$10,000$`: a group with a leading zero shows that they join one number. */
const SPLIT = "[1-9]\\d{0,2}(?=,? (?:\\d{3},? ){0,4}0\\d\\d(?!\\d))(?:,? \\d{3}(?!\\d)){1,5}";
const CORE = sticky(`${SPLIT}|\\d{1,3}\\. 0\\d+(?![\\d.])|\\d+(?:[.,]\\d+|·(?!10(?:\\s?\\^|[⁺⁻⁰¹²³⁴-⁹]|\\s?-\\d))\\d+|[\\u2006\\u2009\\u200a\\u202f]\\d+|\\u00a0\\d{3}(?!\\d))*|(?<![\\p{L}\\p{N}.,)\\]])\\.\\d+`);
/**
 * One number or two? `4 686 lines` could be columns of a table, `16, 384 tokens` a list, `0. 95` two sentences, and
 * `5 × 106` was 5 × 10⁶ before the text lost its raised digits. Nobody can tell, so they are kept as they stand, and their
 * parts are no numbers of the text. In a longer row, as in `12 768 12 3072` or `1, 100 and 900`, the numbers are plain.
 */
const UNCLEAR = sticky(`(?!${SPLIT})(?:(?<![\\d%] )(?:[1-9]\\d?(?: \\d{3}(?![\\p{L}\\d]|[.,]\\d)){1,2}(?! \\d)|[1-9]\\d\\d \\d{3}(?= \\p{Ll}))|(?<!\\d, )[1-9]\\d{0,2}(?:, \\d{3}(?!\\d)){1,5}(?=[ -](?!(?:and|or|to) )\\p{L})`
  + "|0\\. [1-9]\\d*(?![\\d.])|\\d(?:\\.\\d+)? ?[×x] ?10(?:[1-9]|1\\d)(?![\\d.,]{0,9}\\d))");
/** Letters that read as digits: `5O%`, `O.5`. They are kept as written, so only the same spelling matches them. */
const DISGUISED = sticky(`${BEFORE}(?:\\d(?:[.,]?\\d)*[.,]*[OoIl][\\dOoIl]*(?:[.,][\\dOoIl]+)*|[OoIl]+[.,]\\d[\\dOoIl]*)${AFTER}`);
/** Digits that belong to a word: `BM25`, `CO2`, `l9`; and `3D`, `21st`. The word is compared as a whole, so BM25 gives nobody the number 25. */
const NAME = sticky(`${BEFORE}[\\p{Script=Latin}\\p{Script=Greek}]+\\d[\\p{Script=Latin}\\d]*(?:[.,]\\d+)*`);
/** `Figure 8` and `Eq. (6)` are names, too: they count nothing. */
const PART_NUMBER = "(?:[a-z]\\.?)?\\d+(?:\\.\\d+)*[a-h]?";
const PART = sticky(`${BEFORE}(?:fig(?:ure)?s?|tab(?:\\.|les?)|sect?(?:\\.|ions?)|secs\\.|eqn?s?|equations?|appendi(?:x|ces)|algorithms?|theorems?|lemmas?|chapters?|footnotes?|pages?)\\.?\\s(?:\\(${PART_NUMBER}\\)|${PART_NUMBER}${AFTER})`, "i");
const SUFFIX = sticky("\\p{Script=Latin}+(?![\\p{L}\\d])");
const FRACTION = sticky("\\s?\\/\\s?(\\d+)(?![\\d/]|\\s?\\/\\s?\\d)");
const VULGAR = sticky("\\s?([¼-¾⅐-⅞↉])");
/** The part of `2 1/2`, `2-1/2` and `2 and 1/2`. */
const MIXED = sticky("(?:[\\s-]|\\sand\\s)([1-9]\\d?)\\/(\\d\\d?)(?![\\d.\\/])");
const SCRIPT = sticky("[⁺⁻]?[⁰¹²³⁴-⁹]+|[₊₋]?[₀-₉]+");
const EXPONENT = sticky(`[eE]([+-]?)(\\d+)${AFTER}`);
const CARET = "(?:\\s?(?:\\^|\\*\\*)\\s?|\\s(?:raised\\s)?to\\sthe\\spower\\s(?:of\\s)?)[({]?([-+]?)(\\d+)[)}]?|([-⁺⁻]?)([⁰¹²³⁴-⁹]+)";
const POWER = sticky(CARET);
/** `10-6` was 10⁻⁶: no range runs downwards. */
const LOWERED = sticky("-([1-9])(?![\\d.,-]{0,9}\\d)");
/** The last form is a power of ten whose superscript was lost when the text was taken out of a PDF. */
const TIMES_TEN = sticky(`\\s?[×x*·]\\s?10(?:${CARET}|\\s?(-)(\\d{1,2})(?!\\d))`);
const SCALE = sticky(`([KMBT])${AFTER}|(?:\\s|-)?(hundred|thousand|million|billion|trillion|quadrillion|lakh|crore|dozen|mn|mln|bn|tn)s?${AFTER}`, "i");
const SCALES: Record<string, string> = {
  k: "K", m: "M", b: "B", t: "T", mn: "M", mln: "M", bn: "B", tn: "T", hundred: "H", thousand: "K", million: "M", billion: "B", trillion: "T", quadrillion: "e15", lakh: "e5", crore: "e7", dozen: " dozen",
};
const WORDS = sticky("[a-z]+", "i");
const GAP = sticky("[\\s–-]");
const ROMAN = sticky(`${BEFORE}(?:[IVXLCDM]+|[ivxlc]+)${AFTER}`);
const ROMAN_VALUE = /^M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/;
const ROMAN_CONTEXT = sticky("\\s?(?:%|(?:percent|percentage points?|points?|pp|thousand|million|billion)(?!\\p{L})|-?fold(?!\\p{L}))", "i");
/** Before `90s` and `20s` these show a decade or an age, and no seconds. */
const DECADE = /(?:['\u2019]|(?<!\p{L})(?:their|his|her|early|late|mid)[\s–-])$/iu;
/** What follows a small numeral that counts something: "xii of them", "xi patients", but not "(iii)", "xi is" or "iv infusion". */
const [SMALL_WORD, PLURAL] = [sticky("\\s\\p{Ll}"), sticky("\\s\\p{Ll}{3,}s(?!\\p{L})")];
const COMPARATOR = /[<>≤≥≈~∼±≲≳≪≫]\s?$/u;
const SHARE = sticky(`[%‰]|(?:percent|per\\scent|pct|percentage[\\s-]points?|orders?\\sof\\smagnitude)${AFTER}`, "i");

const SUPERSCRIPTS = "⁰¹²³⁴⁵⁶⁷⁸⁹";
const plain = (text: string) => [...text].map((c) => { const i = SUPERSCRIPTS.indexOf(c); return i >= 0 ? String(i) : c >= "₀" ? String(c.charCodeAt(0) - 0x2080) : c; }).join("");
const power = (sign: string | undefined, digits: string) => `${sign === "-" || sign === "⁻" ? "-" : ""}${plain(digits).replace(/^0+(?=\d)/, "")}`;

export function numberTokens(chars: readonly string[]): NumberToken[] {
  const at = visible(chars);
  const text = flatten(at.map((i) => chars[i]!));
  const tokens: NumberToken[] = [];
  /** End of the last token, and where to look for the next one. */
  let [last, end] = [0, 0];
  for (;;) {
    POSSIBLE_START.lastIndex = end;
    const start = POSSIBLE_START.exec(text)?.index;
    if (start === undefined) return at.length === chars.length ? tokens : tokens.map((token) => ({ ...token, start: at[token.start]!, end: at[token.end - 1]! + 1, from: at[token.from]!, to: at[token.to - 1]! + 1 }));
    const token = numeral(text, start, last) ?? named(text, start) ?? spelled(text, start) ?? roman(text, start) ?? share(text, start, last);
    const before = tokens.at(-1);
    if (token && before) tokens[tokens.length - 1] = ranged(text, before, token);
    if (token) tokens.push(token);
    end = token ? (last = token.to) : start + 1;
  }
}

function finish(text: string, canonical: string, start: number, end: number, implied: string | null = null, numeralStart = start): NumberToken {
  const currency = CURRENCY_BEFORE.exec(text.slice(Math.max(0, numeralStart - 4), numeralStart));
  let from = currency ? Math.min(start, numeralStart - currency[0].length) : start;
  from -= COMPARATOR.exec(text.slice(Math.max(0, from - 2), from))?.[0].length ?? 0;
  const unit = unitAt(text, end);
  const more = unit && matchAt(AND_A_PART, text, unit.end);
  if (more) canonical += isSpelled(canonical) ? ` and a ${more[1]!.toLowerCase()}` : ` 1/${PARTS.get(more[1]!.toLowerCase())}`;
  return { text: canonical, unit: currency ? currencyOf(currency[0])! : implied ?? unit?.unit ?? null, start, end, from, to: (unit?.end ?? end) + (more?.[0].length ?? 0) };
}

/**
 * The first number of a range has the unit of the last: `5 to 10 ms`. In `2-3 million` nobody can tell whether the 2
 * counts millions, so it is kept with what follows. Neither may stand alone.
 */
function ranged(text: string, low: NumberToken, high: NumberToken): NumberToken {
  const before = text.slice(Math.max(0, low.from - 20), low.from);
  const gap = text.slice(low.to, high.start);
  const count = high.text.replace(MAGNIFIED, "");
  if (MAGNIFIED.test(low.text)) return low;
  if (!/^\s?±\s?$/.test(gap) && !(RANGE.test(`${before}#${gap}`) && isLess(valueOf(low.text), valueOf(count)))) return low;
  // Neither "from 1 to 1e5" nor "Llama 3-8B".
  const written = text.slice(high.start, high.end);
  const isUnclear = count !== high.text && !/\de/i.test(written) && !(/\d[kmbt]$/i.test(written) && /\p{Lu}[\p{L}\p{N}]*\s$/u.test(before));
  return isUnclear || (low.unit === null && high.unit !== null) ? { ...low, text: isUnclear ? `${low.text}-${high.text}` : low.text, unit: low.unit ?? high.unit, to: high.to } : low;
}

function named(text: string, start: number): NumberToken | null {
  const name = matchAt(PART, text, start) ?? matchAt(NAME, text, start);
  if (name) return finish(text, name[0], start, start + name[0].length);
  const vague = matchAt(VAGUE, text, start);
  return vague && finish(text, vague[0].toLowerCase().replaceAll(/[\s–-]/g, " "), start, start + vague[0].length);
}

/**
 * Whatever stands before a percent sign is meant as a number, even if nothing here can read it: `Ⅸ%`, `many percent`,
 * `a percentage point`. It is kept as written, so only evidence that says the same can support it.
 */
function share(text: string, start: number, last: number): NumberToken | null {
  if (!matchAt(SHARE, text, start)) return null;
  const from = Math.max(last, start - 40);
  const word = /[^\s([{]+(?=\s?$)/u.exec(text.slice(from, start));
  if (!word || /^(?:in|of|as|the|per|and|or)$/i.test(word[0])) return null;
  return finish(text, word[0], from + word.index, from + word.index + word[0].length);
}

/** `last` is the end of the number before, if there is one: "9 - 19%" is a range and holds no "- 19%". */
function numeral(text: string, start: number, last = 0): NumberToken | null {
  const disguised = matchAt(DISGUISED, text, start);
  if (disguised) return finish(text, disguised[0], start, start + disguised[0].length);
  const raised = matchAt(SCRIPT, text, start);
  if (raised) return finish(text, script(raised[0]), start, start + raised[0].length);
  const vulgar = matchAt(VULGAR, text, start);
  if (vulgar) return fraction(text, script(vulgar[0]), start, start + vulgar[0].length);

  let at = start;
  const sign = text[at + 1] === " " && last > 0 && text.slice(last, at).trim() === "" ? undefined : matchAt(SIGN, text, at)?.[0];
  if (sign) {
    at++;
    at += matchAt(CURRENCY, text, at)?.[0].length ?? 0;
    if (text[at] === " ") at++;
  }
  const unclear = matchAt(UNCLEAR, text, at);
  const core = unclear ?? matchAt(CORE, text, at);
  if (!core) return null;
  const numeralStart = at;
  let number = unclear ? core[0] : core[0].replaceAll(/\s/g, "");
  let end = at + core[0].length;
  const take = (pattern: RegExp): RegExpExecArray | null => {
    const match = matchAt(pattern, text, end);
    if (match) end += match[0].length;
    return match;
  };

  let match: RegExpExecArray | null;
  if ((/^\d{3}0$/.test(number) || (/^\d0$/.test(number) && DECADE.test(text.slice(Math.max(0, start - 7), start)))) && /^s(?!\p{L})/u.test(text.slice(end, end + 2))) return { ...finish(text, `${number}s`, start, end + 1, null, numeralStart), unit: null, to: end + 1 };
  const part = /^\d+$/.test(number) ? partAfter(text, start, end, number) : null;
  if (part) return fraction(text, `${sign && sign !== "+" ? "-" : ""}${number}${part.text}`, start, part.end, numeralStart);
  if ((match = take(TIMES_TEN))) number += `e${power(match[1] ?? match[3] ?? match[5], (match[2] ?? match[4] ?? match[6])!)}`;
  else if ((match = take(EXPONENT))) number += `e${power(match[1], match[2]!)}`;
  else if (number === "10" && (match = take(LOWERED))) number += `^-${match[1]}`;
  // After a longer number a raised digit may be the mark of a footnote.
  else if (/^\d{1,2}$/.test(number) || !/[-⁺⁻⁰¹²³⁴-⁹]/.test(text[end] ?? "") ? (match = take(POWER)) : null) number += `^${power(match![1] ?? match![3], (match![2] ?? match![4])!)}`;
  if ((match = scaleAt(text, end))) {
    end += match[0].length;
    number += SCALES[(match[1] ?? match[2])!.toLowerCase()];
  }
  if (/^\d+$/.test(number) && !unitAt(text, end) && (match = take(SUFFIX))) number += match[0];
  return finish(text, sign && sign !== "+" ? `-${number}` : number, start, end, null, numeralStart);
}

/** What makes a whole number a fraction: `2/3`, `9 tenths`, `2 ½`, `2 1/2`, `2 and a half`. */
function partAfter(text: string, start: number, end: number, number: string): { text: string; end: number } | null {
  let match = /\/\s?$/.test(text.slice(Math.max(0, start - 2), start)) ? null : matchAt(FRACTION, text, end);
  if (match) return { text: `/${match[1]}`, end: end + match[0].length };
  const word = wordAfter(text, { end });
  const part = word && PARTS.get(word.word);
  if (part && (word.word.endsWith("s") || number === "1")) return { text: `/${part}`, end: word.end };
  if ((match = matchAt(VULGAR, text, end))) return { text: ` ${script(match[1]!)}`, end: end + match[0].length };
  if ((match = matchAt(MIXED, text, end)) && Number(match[1]) < Number(match[2])) return { text: ` ${match[1]}/${match[2]}`, end: end + match[0].length };
  const mixed = word && andPart(text, word);
  return mixed && { text: ` ${mixed.value.join("/")}`, end: mixed.end };
}

/** `M`, `B` and `T` count only in capitals: `5m` is a length and `Figure 2b` a label. */
function scaleAt(text: string, at: number): RegExpExecArray | null {
  const match = matchAt(SCALE, text, at);
  return match?.[1] && /^[mbt]$/.test(match[1]) ? null : match;
}

function script(chars: string): string {
  const parts = /^(\d+)\/(\d+)$/.exec(chars.normalize("NFKD").replace("\u2044", "/"));
  if (parts) return parts[0];
  const low = /[₀-₉]/.test(chars);
  return `${low ? "_" : "^"}${/[⁻₋]/.test(chars) ? "-" : ""}${plain(chars.replace(/^[⁺⁻₊₋]/, ""))}`;
}

// ---- numbers in words ----

const list = (words: string, from = 0, step = 1n) => words.split(" ").map((word, i): [string, bigint] => [word, (BigInt(from) + BigInt(i)) * step]);
const UNITS = new Map(list("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen"));
for (const zero of ["nought", "naught", "nil"]) UNITS.set(zero, 0n);
const TENS = new Map([...list("twenty thirty forty fifty sixty seventy eighty ninety", 2, 10n), ["fourty", 40n], ["ninty", 90n]] as [string, bigint][]);
const BIG = new Map<string, bigint>([["dozen", 12n], ["hundred", 100n], ["thousand", 10n ** 3n], ["million", 10n ** 6n], ["billion", 10n ** 9n], ["trillion", 10n ** 12n], ["quadrillion", 10n ** 15n]]);
const MAGNITUDE = `(?:${[...BIG.keys()].join("|")})`;
/** Without an exact value, so compared as written: `a few hundred`, `tens of thousands`, `in their fifties`. A `thirty-second` clip is no 32nd one. */
const VAGUE = sticky(`${BEFORE}(?:(?:few|several|many|some|multi|quarter|couple(?:\\sof)?)(?:[\\s–-]${MAGNITUDE})+|(?:tens|${MAGNITUDE}s)(?:\\sof\\s${MAGNITUDE}s)*|(?:twen|thir|for|fif|six|seven|eigh|nine)t(?:ies|y[\\s–-]second))${AFTER}`, "i");
/** What a share is a share of. "Half a million" holds no million, and "a tenth of one percent" no percent. */
const WHOLE = sticky(`[\\s–-](?:of\\s)?(?:(?:an?|one|1)[\\s–-])?(${MAGNITUDE})${AFTER}`, "i");
const ONE = sticky("[\\s–-](?:of\\s)?(?:an?|one|1)(?=[\\s%‰-])", "i");
const AND_A_PART = sticky(`\\sand\\sa\\s(half|quarter)(?!\\p{L}|\\s(?:of|as|the|less|more|${MAGNITUDE})(?!\\p{L}))`, "i");
/** What makes a number larger: the `M` of `3M`, the `e5` of `3e5`, "hundred thousand". */
const MAGNIFIED = new RegExp(`(?:[HKMBT]|e-?\\d+| ${MAGNITUDE})+$`);
/** `#` stands for the first number. One that a hyphen joins to a word is a name, as in `GPT-4-32k`. */
const RANGE = /(?:\bbetween\s#\sand\s|(?<![\p{L}\p{N}]-)#-?\s?(?:[-–]|to|or)\s?)(?:[$€£¥]\s?)?$/iu;
/** "First", "second" and "third" order the text itself far more often than they count, so alone they are not numbers. */
const ORDINALS = new Map(list("first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth", 1));
for (const [word, value] of [...list("twentieth thirtieth fortieth fiftieth sixtieth seventieth eightieth ninetieth", 2, 10n), ["hundredth", 100n], ["thousandth", 1000n], ["millionth", 10n ** 6n], ["billionth", 10n ** 9n], ["trillionth", 10n ** 12n]] as [string, bigint][]) ORDINALS.set(word, value);
const PARTS = new Map<string, bigint>([["half", 2n], ["halves", 2n], ["quarter", 4n], ["quarters", 4n]]);
for (const [word, value] of ORDINALS) if (value > 2n) PARTS.set(word, value).set(`${word}s`, value);
/** After "a third" these words, or no word, show a part; any other word follows an ordinal, as in "a third system". */
const AFTER_PART = new Set([...BIG.keys(), ..."of as more less fewer lower higher larger smaller greater faster slower better worse shorter longer cheaper the in on for with at from to when while and or but than compared relative".split(" ")]);
const FACTORS = new Map<string, [Rational, string | null]>([["twice", [[2n, 1n], "x"]], ["thrice", [[3n, 1n], "x"]]]);
for (const [word, value] of list("double triple quadruple quintuple sextuple septuple octuple", 2).concat([["treble", 3n]])) for (const form of [word, `${word}d`, `${word}s`, word.replace(/e$/, "ing")]) FACTORS.set(form, [[value, 1n], "x"]);
for (const word of ["half", "halve", "halved", "halves", "halving"]) FACTORS.set(word, [[1n, 2n], null]);
for (const [word, value] of [...UNITS, ...TENS, ...BIG]) FACTORS.set(`${word}fold`, [[value, 1n], "x"]);
/** They count only before "of": "a couple of corpora". */
const GROUPS = new Map<string, bigint>([["couple", 2n], ["duo", 2n], ["trio", 3n], ["quartet", 4n], ["quintet", 5n], ["score", 20n]]);
/** "A score of 63.2%", "of at least ninety points" and "of the model" measure something. Twenty are only a score of many things. */
const MANY = new RegExp(`^\\sof\\s(?!(?:the|an?|its|their|our|this|these|those|each|all|both|any)\\s|(?:[\\p{L}-]+\\s){0,2}(?:${[...UNITS.keys(), ...TENS.keys(), ...BIG.keys()].join("|")})(?!\\p{L}))`
  + "(?:[\\p{L}-]+\\s){0,2}(?:\\p{L}{2,}(?<![sui])s|corpora|people|children|women|men|criteria|phenomena|media|mice|species|series)(?!\\p{L})", "iu");
/** `twentyfive`: no dictionary has it and everybody reads it. Kept as written, like a disguised digit. */
const RUN_TOGETHER = new RegExp(`^(?:${[...UNITS.keys(), ...TENS.keys(), ...BIG.keys(), ...PARTS.keys()].join("|")}){2,}$`);

type Rational = readonly [numerator: bigint, denominator: bigint];
interface Phrase { words: string[]; value: Rational; end: number; unit: string | null }
interface Word { word: string; start: number; end: number }

function wordAt(text: string, index: number): Word | null {
  const match = matchAt(WORDS, text, index);
  const end = index + (match?.[0].length ?? 0);
  return match && !/^[\p{L}\p{N}]/u.test(text.slice(end, end + 1)) ? { word: match[0].toLowerCase(), start: index, end } : null;
}
const wordAfter = (text: string, { end }: { end: number }): Word | null => (matchAt(GAP, text, end) ? wordAt(text, end + 1) : null);
/** The "third" of "one third-party tool" belongs to the party. */
const isOfNext = (text: string, word: Word): boolean => ORDINALS.has(word.word) && !"–-".includes(text[word.start - 1]!) && "–-".includes(text[word.end] ?? " ");

function spelled(text: string, start: number, signed = false): NumberToken | null {
  const first = wordAt(text, start);
  const before = text.slice(Math.max(0, start - 5), start);
  if (!first) return null;
  if (RUN_TOGETHER.test(first.word)) return finish(text, first.word, start, first.end);
  if (first.word === "minus" || first.word === "negative") {
    const next = signed ? null : (numeral(text, first.end + 1) ?? spelled(text, first.end + 1, true));
    return next && !next.text.startsWith("-") ? { ...next, text: /^[a-z]/.test(next.text) ? `minus ${next.text}` : `-${next.text}`, start, from: start } : null;
  }
  if (first.word === "one" && (/\bno\s$/i.test(before) || ["another", "of"].includes(wordAfter(text, first)?.word ?? ""))) return null;
  if (/\bnon-$/i.test(before)) return null;
  // "An hour and a half"
  const unit = /^an?$/.test(first.word) ? unitAt(text, first.end) : null;
  if (unit && matchAt(AND_A_PART, text, unit.end)) return finish(text, "one", start, first.end);
  const phrase = phraseAt(text, first, false);
  return phrase && finish(text, phrase.words.join(" "), start, phrase.end, phrase.unit);
}

/** `whole`: the text is a recorded token, in which a hyphen has become a space. */
function phraseAt(text: string, first: Word, whole: boolean): Phrase | null {
  const phrase = plainPhraseAt(text, first, whole);
  const rest = phrase && phrase.value[1] > 1n ? wholeAt(text, phrase.end) : null;
  if (!rest?.word) return rest ? { ...phrase!, end: rest.end } : phrase;
  return { ...phrase!, words: [...phrase!.words, rest.word], value: [phrase!.value[0] * BIG.get(rest.word)!, phrase!.value[1]], end: rest.end };
}

function wholeAt(text: string, end: number): { word?: string; end: number } | null {
  const whole = matchAt(WHOLE, text, end);
  if (whole) return { word: whole[1]!.toLowerCase(), end: end + whole[0].length };
  const one = matchAt(ONE, text, end);
  return one && unitAt(text, end + one[0].length) ? { end: end + one[0].length } : null;
}

/** A fraction in digits, with what it is a share of. */
function fraction(text: string, canonical: string, start: number, end: number, numeralStart = start): NumberToken {
  const whole = wholeAt(text, end);
  return finish(text, whole?.word ? `${canonical} ${whole.word}` : canonical, start, whole?.end ?? end, null, numeralStart);
}

function plainPhraseAt(text: string, first: Word, whole: boolean): Phrase | null {
  const next = wordAfter(text, first);
  const partOf = (noun: Word): Phrase => ({ words: ["a", noun.word], value: [1n, PARTS.get(noun.word)!], end: noun.end, unit: null });
  if (/^an?$/.test(first.word)) {
    const noun = next && /^(?:mere|full|good|whole|further|bare|solid)$/.test(next.word) ? wordAfter(text, next) : next;
    return noun && PARTS.has(noun.word) && !isOrdinal(text, noun) ? partOf(noun) : null;
  }
  const factor = FACTORS.get(first.word);
  if (factor) return { words: [first.word], value: factor[0], end: first.end, unit: factor[1] };
  const group = GROUPS.get(first.word);
  if (group !== undefined) return whole || (first.word === "score" ? /(?<!\p{L})an?\s$/iu.test(text.slice(0, first.start).slice(-3)) && MANY.test(text.slice(first.end, first.end + 100)) : next?.word === "of") ? { words: [first.word], value: [group, 1n], end: first.end, unit: null } : null;
  // "The top third of them", but not "the third of three".
  if (next?.word === "of" && PARTS.has(first.word) && !/\bthe\s$/i.test(text.slice(Math.max(0, first.start - 5), first.start))) return partOf(first);
  const alone = ORDINALS.get(first.word);
  if (alone !== undefined && alone > 3n) return { words: [first.word], value: [alone, 1n], end: first.end, unit: null };

  const integer = integerAt(text, first);
  if (!integer) return null;
  const { words, value } = integer;
  let { last } = integer;
  const follower = wordAfter(text, last);
  if (follower?.word === "point") {
    const digits: string[] = [];
    for (let digit = wordAfter(text, follower); digit && (UNITS.get(digit.word) ?? 10n) < 10n; digit = wordAfter(text, digit)) {
      digits.push(digit.word);
      last = digit;
    }
    if (digits.length > 0) {
      const scale = 10n ** BigInt(digits.length);
      return { words: [...words, "point", ...digits], value: [value * scale + BigInt(digits.map((digit) => UNITS.get(digit)).join("")), scale], end: last.end, unit: null };
    }
  }
  const part = follower && PARTS.get(follower.word);
  if (part && (value === 1n || follower!.word.endsWith("s") || whole || text[last.end] === "-") && !isOfNext(text, follower!)) return { words: [...words, follower!.word], value: [value, part], end: follower!.end, unit: null };
  const mixed = follower && andPart(text, follower);
  if (mixed) return { words: [...words, "and", ...mixed.words], value: [value * mixed.value[1] + mixed.value[0], mixed.value[1]], end: mixed.end, unit: null };
  return { words, value: [value, 1n], end: last.end, unit: null };
}

/** What "and" adds in "two and a half" and "one and three quarters". */
function andPart(text: string, and: Word): Phrase | null {
  const first = and.word === "and" ? wordAfter(text, and) : null;
  const count = first && (/^an?$/.test(first.word) ? 1n : UNITS.get(first.word));
  const noun = count ? wordAfter(text, first!) : null;
  const part = noun && PARTS.get(noun.word);
  if (!count || !part || count >= part || isOrdinal(text, noun)) return null;
  return { words: [first!.word, noun.word], value: [count, part], end: noun.end, unit: null };
}

/** The "third" of "a third system" counts the systems. */
function isOrdinal(text: string, noun: Word): boolean {
  const follower = ORDINALS.has(noun.word) ? wordAfter(text, noun) : null;
  return follower !== null && !AFTER_PART.has(follower.word);
}

/** Also "twenty-fifth", "one hundred and fifth" and "two-hundredth", but "one fifth" and "one hundredth" are shares. */
function integerAt(text: string, first: Word): { words: string[]; value: bigint; last: Word } | null {
  const words: string[] = [];
  let total = 0n;
  let group = 0n;
  /** The next word has to be smaller than this: "twenty five", but not "five twenty". */
  let room = 1000n;
  let lastBig = 10n ** 18n;
  let last: Word | null = null;
  for (let word: Word | null = first; word; word = wordAfter(text, word)) {
    if (word.word === "and") {
      if (!BIG.has(words.at(-1)!) || andPart(text, word)) break;
      continue;
    }
    const ordinal = last && word.word !== "second" && !isOfNext(text, word) ? ORDINALS.get(word.word) : undefined;
    const cardinal = group > 1n ? word.word.replace(/th$/, "") : word.word;
    const small = UNITS.get(word.word) ?? TENS.get(word.word) ?? (ordinal && ordinal < 100n ? ordinal : undefined);
    const big = BIG.get(cardinal);
    if (small !== undefined) {
      if (small >= room || (small === 0n && last)) break;
      group += small;
      room = TENS.has(word.word) ? 10n : 0n;
    } else if (cardinal === "hundred") {
      if (group >= 100n || (last && group === 0n)) break;
      group = (group || 1n) * 100n;
      room = 100n;
    } else if (big !== undefined) {
      if (big >= lastBig || (last && group === 0n)) break;
      total += (group || 1n) * big;
      group = 0n;
      lastBig = big;
      room = big > 12n ? 1000n : 0n;
    } else break;
    words.push(word.word);
    last = word;
    if (ordinal) break;
  }
  return last && { words, value: total + group, last };
}

// ---- Roman numerals ----

/**
 * "ML", "CI" and "CV" are valid Roman numerals, so letters alone prove nothing. Counted are numerals of at least two
 * letters from I, V and X, long ones, small ones before a word, and every numeral that a unit or a magnitude follows.
 */
function roman(text: string, start: number): NumberToken | null {
  const match = matchAt(ROMAN, text, start);
  if (!match || !ROMAN_VALUE.test(match[0].toUpperCase())) return null;
  const end = start + match[0].length;
  if (!/^(?:[IVX]{2,}|(?=.*X)[IVXLC]{3,}|[A-Z]{4,})$/.test(match[0]) && !matchAt(ROMAN_CONTEXT, text, end) && !(/^[ivx]{2,}$/.test(match[0]) && matchAt(match[0].length > 2 ? SMALL_WORD : PLURAL, text, end))) return null;
  return finish(text, match[0], start, end);
}

// ---- numbers next to each other ----

/** What stands between two numerals that a reader takes for one: `1 900`, `1_900`, `1. 9%`, `100²`. */
const JOINT = /^(?:\s*(?:[_.]|(?<=\s),))?\s*$/;
const SPOKEN_JOINT = /^\s(?:point|dot|comma)\s$/i;
/** `1, 900 documents`, but neither `1, 900 and 5` nor `5, 10, 900`. */
const SPLIT_GROUP = sticky("(?<!\\d, )\\d{1,3}, \\d{3}(?![\\d,;)\\]]|\\.\\d|\\s(?:and|or|&)\\s)");

/**
 * Numbers with nothing between them that would keep them apart for a reader. Evidence with a 1 and a 900 does not
 * say "1 900", so such a row is recorded and compared as a whole, besides the numbers in it.
 */
export function numberRows(chars: readonly string[], tokens: readonly NumberToken[]): NumberToken[] {
  const text = flatten(chars);
  const rows: NumberToken[] = [];
  for (const [i, token] of tokens.entries()) {
    const before = tokens[i - 1];
    if (!before) continue;
    const gap = text.slice(before.end, token.start);
    const digits = /^[-\d.]/.test(before.text) && /^[-\d.^_]/.test(token.text);
    const multiplied = BIG.has(token.text.replace(/s$/, ""));
    if (!SPOKEN_JOINT.test(gap) && !(JOINT.test(gap) && (digits || multiplied)) && !matchAt(SPLIT_GROUP, text, before.start)) continue;
    const first = rows.at(-1)?.to === before.to ? rows.pop()! : before;
    rows.push({ ...token, text: `${first.text}${gap.replaceAll(/\s+/g, " ")}${token.text}`, unit: null, start: first.start, from: first.from });
  }
  return rows;
}

// ---- comparing ----

const ZEROS: Record<string, number> = { H: 2, K: 3, M: 6, B: 9, T: 12 };
const values = new Map<string, Rational | null>();

/** The exact value of a canonical token as a reduced fraction, or null if it has none, like a version number. */
export function valueOf(token: string): Rational | null {
  let value = values.get(token);
  if (value === undefined) {
    if (values.size > 10_000) values.clear();
    values.set(token, value = computeValue(token));
  }
  return value;
}

function computeValue(token: string): Rational | null {
  const negative = /^(?:minus |-)(?!minus |-)/.exec(token);
  if (negative) {
    const value = computeValue(token.slice(negative[0].length));
    return value && [-value[0], value[1]];
  }
  const digits = /^(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d+))?([HKMBT])?(?:e(-?\d{1,3}))?$/.exec(token);
  if (digits && (digits[1] ?? digits[2])) {
    const fraction = digits[2] ?? "";
    const shift = (digits[3] ? ZEROS[digits[3]]! : 0) + Number(digits[4] ?? 0) - fraction.length;
    const number = BigInt((digits[1] ?? "").replaceAll(",", "") + fraction);
    return reduce(shift >= 0 ? [number * 10n ** BigInt(shift), 1n] : [number, 10n ** BigInt(-shift)]);
  }
  const parts = /^(?:(\d+) )?(\d+)\/(\d+)(?: ([a-z]+))?$/.exec(token);
  if (parts) return BigInt(parts[3]!) === 0n ? null : reduce([(BigInt(parts[1] ?? 0) * BigInt(parts[3]!) + BigInt(parts[2]!)) * (BIG.get(parts[4]!) ?? 1n), BigInt(parts[3]!)]);
  // A single small letter is a variable: "x% of them" does not say 10%.
  const first = wordAt(token, 0);
  const phrase = first && phraseAt(token, first, true);
  return phrase && phrase.end === token.length ? reduce(phrase.value) : null;
}

function reduce([n, d]: Rational): Rational {
  let [a, b] = [n, d];
  while (b) [a, b] = [b, a % b];
  return [n / a, d / a];
}

const isLess = (a: Rational | null, b: Rational | null): boolean => a !== null && b !== null && a[0] * b[1] < b[0] * a[1];
const isSpelled = (token: string) => /^[a-zA-Z]/.test(token);

/** Digits are compared as written, because the author can copy them; a number in words is compared by its value. */
function sameNumber(a: string, b: string): boolean {
  if (a === b) return true;
  if (!isSpelled(a) && !isSpelled(b)) return false;
  const [x, y] = [valueOf(a), valueOf(b)];
  return x !== null && y !== null && x[0] === y[0] && x[1] === y[1];
}

/** Recorded form of the numbers of a fragment (`Fragment.numbers`). */
export type RecordedNumber = readonly [text: string, unit: string | null];
export const recordedNumbers = (chars: readonly string[], tokens = numberTokens(chars)): RecordedNumber[] => [...tokens, ...numberRows(chars, tokens)].map(({ text, unit }) => [text, unit]);
export interface NumberProblem { token: NumberToken; reason: Extract<CheckReason, "number_missing" | "unit_conflict"> }

/** Whether the evidence has one of these numbers, and never with the unit that it has here: 20% out of "top-20", 9 people out of 9%. */
export const unitDiffers = (tokens: readonly NumberToken[], evidence: readonly RecordedNumber[]): boolean => tokens.some((token) => {
  const same = evidence.filter(([text]) => sameNumber(token.text, text));
  return same.length > 0 && !same.some(([, unit]) => unit === token.unit);
});

/** Every number must be in the evidence. Its unit conflicts only if the evidence has the number with other units alone. */
export function compareNumbers(tokens: readonly NumberToken[], evidence: readonly RecordedNumber[]): NumberProblem[] {
  return tokens.flatMap((token): NumberProblem[] => {
    const same = evidence.filter(([text]) => sameNumber(token.text, text));
    if (same.length === 0) return [{ token, reason: "number_missing" }];
    return token.unit !== null && same.every(([, unit]) => unit !== null && unit !== token.unit) ? [{ token, reason: "unit_conflict" }] : [];
  });
}
