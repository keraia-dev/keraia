// SPDX-License-Identifier: AGPL-3.0-only

/** The property White_Space of Unicode, written out, because `\s` and `trim` mean something else in every language. It has not changed since Unicode 6.3. */
export const WHITESPACE: readonly string[] = [
  ..."\t\n\v\f\r \u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000",
];
const SPACES = new Set(WHITESPACE);
export const isSpace = (c: string | undefined): boolean => c !== undefined && SPACES.has(c);

/** Positions of all characters but whitespace after whitespace: readers, and TeX, see one space. */
export const visible = (chars: readonly string[]): number[] => chars.flatMap((c, i) => (isSpace(c) && isSpace(chars[i - 1]) ? [] : [i]));

/** Letters and signs of other alphabets that look like ASCII ones, and are the usual way around a pattern. */
const LOOKALIKES = new Map(Object.entries({
  a: "αаɑᴀ", b: "Ьƅʙ", c: "сϲᴄ", d: "ԁđᴅ", e: "еεҽᴇ", f: "ꜰ", g: "ɡɢ", h: "һհʜ", i: "ιіıɩɪ", j: "јϳᴊ", k: "κкĸᴋ", l: "łӏʟ", m: "ᴍ", n: "ηпŋɴ", o: "οоøօσᴏ", p: "ρрᴘ", q: "ԛ", r: "ʀ", s: "ѕꜱ", t: "τтᴛ", u: "υսᴜ", v: "νѵᴠ", w: "ωԝшᴡ", x: "χх", y: "γуүʏ", z: "ᴢ",
  A: "ΑА", B: "ΒВ", C: "СϹ", D: "Đ", E: "ΕЕ", H: "ΗН", I: "ΙІӀ", J: "ЈͿ", K: "ΚК", L: "Ł", M: "ΜМ", N: "Ν", O: "ΟОØ∅", P: "ΡР", S: "Ѕ", T: "ΤТ", V: "Ѵ", X: "ΧХ", Y: "ΥУҮ", Z: "Ζ",
  "-": "\u2010\u2011\u2212\u02d7", "–": "\u2012\u2014\u2015", "/": "\u2044\u2215\u29f8", ".": "\u06d4\u0701", ":": "\u2236\u02d0\ua789", "%": "\u066a", "×": "✕✖⨯", "·": "\u2219\u22c5\u2022\u30fb", "*": "\u2217\u204e",
  "[": "【〔⟦❲", "]": "】〕⟧❳", "(": "⦅", ")": "⦆",
}).flatMap(([plain, others]) => [...others].map((other): [string, string] => [other, plain])));

/** Spaces that join the groups of a number; every other whitespace separates. */
const NARROW = "\u00a0\u2006\u2009\u200a\u202f";
export const KEPT = /^[⁰¹²³⁴-⁹⁺⁻₀-₉₊₋¼-¾⅐-⅞↉]$/u;
const DIGIT = /^\p{Nd}$/u;
/** What stands for a code point that has no single UTF-16 unit or must not take part in any pattern. */
const OBJECT = "\ufffc";
const SOME_LETTER = "\u01bb";

/**
 * The text as patterns see it: one UTF-16 unit for every code point, so that an index into the result is a
 * code point offset. Digits of all scripts become ASCII digits, letters lose their accents and their disguise.
 */
export function flatten(chars: readonly string[]): string {
  let flat = "";
  for (const c of chars) flat += c >= " " && c <= "~" ? c : foldOne(c);
  return flat;
}

const cache = new Map<string, string>();
function foldOne(c: string): string {
  let folded = cache.get(c);
  if (folded === undefined) cache.set(c, folded = computeFold(c));
  return folded;
}

function computeFold(c: string): string {
  if (NARROW.includes(c) || KEPT.test(c)) return c;
  if (isSpace(c)) return " ";
  if (DIGIT.test(c)) return String(digitValue(c));
  const known = LOOKALIKES.get(c);
  if (known) return known;
  if (/^\p{C}$/u.test(c)) return OBJECT;
  const plain = c.normalize("NFKD").replace(/\p{M}+$/u, "");
  if (plain.length === 1 && plain !== c) return LOOKALIKES.get(plain) ?? plain;
  if (c.length === 1) return c;
  return /^\p{L}$/u.test(c) ? SOME_LETTER : OBJECT;
}

/** Unicode encodes decimal digits only as runs that begin with zero, so the start of the run gives the value. */
function digitValue(c: string): number {
  const point = c.codePointAt(0)!;
  let zero = point;
  while (DIGIT.test(String.fromCodePoint(zero - 1))) zero--;
  return (point - zero) % 10;
}
