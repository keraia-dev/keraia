// SPDX-License-Identifier: AGPL-3.0-only

// Registries and bibliographies write one title in many ways: with HTML entities, JATS or MathML
// tags, TeX commands, typographic characters. Everything here maps those forms to the same words.

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const GREEK = "α alpha β beta γ gamma δ delta ε epsilon ζ zeta η eta θ theta ι iota κ kappa λ lambda μ mu ν nu ξ xi π pi ρ rho σ sigma ς sigma τ tau υ upsilon φ phi χ chi ψ psi ω omega ∞ infty".split(" ");
const GREEK_NAMES = new Set(GREEK.filter((_, i) => i % 2 === 1));
/** TeX commands that are words of the text; the names of all others (fonts, accents) are dropped. */
const TEX_WORDS = new Set([...GREEK_NAMES, ..."log exp max min sin cos lim inf sup det arg mod".split(" ")]);
const TEX_LETTERS: Readonly<Record<string, string>> = { ell: "l", times: "x", o: "o", O: "O", l: "l", L: "L", ss: "ss", ae: "ae", AE: "AE", oe: "oe", OE: "OE", aa: "a", AA: "A", i: "i", j: "j", bmod: "mod", pmod: "mod" };

/** Letters that Unicode does not decompose, and symbols that stand for words. */
const LETTERS = new Map<string, string>([
  ["ß", "ss"], ["æ", "ae"], ["œ", "oe"], ["ø", "o"], ["ł", "l"], ["đ", "d"], ["ð", "d"], ["þ", "th"], ["ı", "i"], ["ħ", "h"], ["×", "x"], ["&", " and "],
  ...Array.from({ length: GREEK.length / 2 }, (_, i): [string, string] => [GREEK[2 * i]!, GREEK[2 * i + 1]!]),
]);
const LETTER = new RegExp(`[${[...LETTERS.keys()].join("")}]`, "gu");

/** What a table has under a name from outside. `constructor` is a name like any other. */
export const lookUp = <T>(table: Readonly<Record<string, T>>, name: string): T | undefined => (Object.hasOwn(table, name) ? table[name] : undefined);

export function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (whole, decimal?: string, hex?: string, name?: string) => {
    if (name) return lookUp(ENTITIES, name.toLowerCase()) ?? whole;
    const code = decimal ? Number(decimal) : Number.parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

/** Text without entities, tags and TeX markup, for people to read. */
export function plainText(markup: string): string {
  // Some registries escape twice: `&amp;lt;i&amp;gt;`.
  return decodeEntities(decodeEntities(markup))
    // MathML puts the 1 of `¹S₀` behind the rest.
    .replace(/(<(?:mml:)?mmultiscripts\b[^<>]*>)((?:(?!<\/?(?:mml:)?mmultiscripts\b)[^])*?)<(?:mml:)?mprescripts\s*\/>((?:(?!<\/?(?:mml:)?mmultiscripts\b)[^])*)/g, "$1$3$2")
    .replace(/<\/?[A-Za-z][\w:.-]*(?:\s[^<>]*)?\/?>/g, "")
    // `\Delta` and `\varepsilon` are the same letters as `\delta` and `\epsilon`.
    .replace(/\\(?:var)?([A-Za-z]+)\s*/g, (_, name: string) => lookUp(TEX_LETTERS, name) ?? (TEX_WORDS.has(name.toLowerCase()) ? name : ""))
    .replace(/\\[^A-Za-z\s]|[{}$]|(?<=\w)[_^](?=\w)/g, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Lower case without diacritics, one spelling per letter. */
export const fold = (text: string): string => text.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(LETTER, (letter) => LETTERS.get(letter)!);

const lettersAndDigits = (text: string): string[] => text.replace(/['’‘ʼ`´]/gu, "").match(/[\p{L}\p{N}]+/gu) ?? [];

export const wordsOf = (text: string): string[] => lettersAndDigits(fold(plainText(text)));

/**
 * Wiley files each formula of a title twice, as text and in TeX: `the mod k $k$ chromatic index`. Gives the title as it
 * is and with each formula once, the better one first. OpenAlex may drop the signs, and then nothing tells the copy
 * from a repetition: `p p collisions`.
 */
export function formsOfTitle(title: string): string[] {
  const SIGN = "\0";
  const text = plainText(title.replaceAll("$", SIGN));
  const words = [...text.matchAll(/[\p{L}\p{N}]+/gu)].map(({ 0: word, index }) => ({ word: fold(word), start: index, end: index + word.length }));
  const joined = (from: number, to: number): string => words.slice(from, to).map(({ word }) => word).join("");
  // `C4`, `O(k)`, `σk` and `Theta` are formulas, `log log` is a part of one, and `Vulpes vulpes` a fox.
  const isSymbol = ({ word, start, end }: (typeof words)[number]) => word.length === 1 || GREEK_NAMES.has(word) || /\d|\p{Script=Greek}/u.test(text.slice(start, end));
  let [clean, at, isCertain] = ["", 0, true];
  for (let i = 1; i < words.length; i++) {
    const gap = text.slice(words[i - 1]!.end, words[i]!.start);
    if (!/^[\s\0()[\]{}\p{Sk}]*$/u.test(gap)) continue;
    let to = Math.min(words.length, i + 12);
    for (; to > i; to--) {
      const copy = joined(i, to);
      let from = i - 1;
      while (from > 0 && joined(from, i).length < copy.length) from--;
      if (joined(from, i) === copy && (gap.includes(SIGN) || words.slice(i, to).some(isSymbol))) break;
    }
    if (to === i) continue;
    clean += text.slice(at, words[i - 1]!.end);
    [at, isCertain, i] = [words[to - 1]!.end, isCertain && gap.includes(SIGN), to - 1];
  }
  if (at === 0) return [title];
  clean = (clean + text.slice(at)).replaceAll(SIGN, "");
  return isCertain ? [clean, title] : [title, clean];
}

/** Levenshtein distance, given up as soon as it must exceed `limit`. */
export function editDistance(a: string, b: string, limit: number): number {
  const [from, to] = [Array.from(a), Array.from(b)];
  if (Math.abs(from.length - to.length) > limit) return limit + 1;
  let row = Array.from({ length: to.length + 1 }, (_, i) => i);
  for (const [i, letter] of from.entries()) {
    const next = [i + 1];
    for (let j = 1; j <= to.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (letter === to[j - 1] ? 0 : 1)));
    if (Math.min(...next) > limit) return limit + 1;
    row = next;
  }
  return row.at(-1)!;
}
