// SPDX-License-Identifier: AGPL-3.0-only

// What a second implementation would otherwise have to take from its own language: classes of Unicode, and the words
// and patterns that stand as constants in the kernel.

import { readFileSync } from "node:fs";
import * as module from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ENCODING_BOUND, UNICODE_LATEX, WHITESPACE, escapeLatex } from "../../../kernel/src/document/index.ts";
import { KEPT, flatten } from "../../../kernel/src/document/fold.ts";
import { isTypable } from "../../../kernel/src/document/latex.ts";
import { reviewStyle, unicodeStyle } from "../../../kernel/src/document/styles.ts";
import { type Files, pretty, text } from "./files.ts";

const LAST = 0x10ffff;
const isSurrogate = (point: number) => point >= 0xd800 && point <= 0xdfff;

/** Ranges of code points, both ends included, as hexadecimal numbers: `41-5A 61-7A AA`. The points are in ascending order. */
function ranges(points: Iterable<number>): string {
  const found: [first: number, last: number][] = [];
  for (const point of points) {
    const open = found.at(-1);
    if (open?.[1] === point - 1) open[1] = point;
    else found.push([point, point]);
  }
  return found.map(([first, last]) => (first === last ? hex(first) : `${hex(first)}-${hex(last)}`)).join(" ");
}
const every: readonly number[] = Array.from({ length: LAST + 1 }, (_, point) => point).filter((point) => !isSurrogate(point));
const those = (has: (c: string) => boolean): string => ranges(every.filter((point) => has(String.fromCodePoint(point))));
const hex = (point: number): string => point.toString(16).toUpperCase();

/** All characters in order, in two texts because the surrogates between them are none. */
const ALL = [every.filter((point) => point < 0xd800), every.filter((point) => point > 0xdfff)].map((points) => points.map((point) => String.fromCodePoint(point)).join(""));
/** The characters of a class. Runs of a pattern over all characters are ranges already, and found a hundred times faster than one by one. */
const inClass = (name: string): string => ranges(ALL.flatMap((all) => [...all.matchAll(new RegExp(`\\p{${name}}+`, "gu"))].flatMap(([run]) => [...run].map((c) => c.codePointAt(0)!))));

const CLASSES = [
  "L", "Lu", "Ll", "M", "N", "Nd", "Nl", "No", "P", "Pd", "S", "C", "Cc", "Cn", "Emoji_Presentation", "Script=Latin", "Script=Greek", "Script=Common", "Script=Inherited",
  "Script=Han", "Script=Hiragana", "Script=Katakana", "Script=Thai", "Script=Lao", "Script=Khmer", "Script=Myanmar",
];

function unicode(): Record<string, unknown> {
  return {
    about: "Classes of Unicode 17.0 as ranges of code points, both ends included. C contains the surrogates D800-DFFF as well, which cannot occur in a text here.",
    unicode: process.versions["unicode"],
    whitespace: WHITESPACE.map((c) => hex(c.codePointAt(0)!)).join(" "),
    classes: Object.fromEntries(CLASSES.map((name) => [name, inClass(name)])),
    typable: those(isTypable),
  };
}

/** Every code point that `fold` changes. The rest stands for itself. */
function fold(): Record<string, unknown> {
  const to = new Map<string, number[]>();
  for (const point of every) {
    const c = String.fromCodePoint(point);
    const folded = flatten([c]);
    if (folded === c) continue;
    const points = to.get(folded);
    if (points) points.push(point);
    else to.set(folded, [point]);
  }
  return {
    about: "The table `fold`: each code point in the ranges is replaced by the character in front of them. Code points that stand nowhere here are not changed, except that one above FFFF stands for FFFC, or for 1BB if it is a letter.",
    map: Object.fromEntries([...to].filter(([folded]) => folded !== "\ufffc" && folded !== "\u01bb").sort(([a], [b]) => (a < b ? -1 : 1)).map(([folded, points]) => [folded, ranges(points)])),
    letterAboveFFFF: hex(0x1bb),
    object: hex(0xfffc),
    objects: ranges((to.get("\ufffc") ?? []).filter((point) => point <= 0xffff)),
    kept: those((c) => KEPT.test(c)),
  };
}

const latex = (): Record<string, unknown> => ({
  about: "The table `unicode-latex@1`. A character that is neither in `table` nor in ASCII gives the flag `glyph_fallback`; those in `encodingBound` can be typed all the same. `accents`: combining marks that have a command behind an ASCII letter.",
  accents: ranges(every.filter((point) => /^\p{M}$/u.test(String.fromCodePoint(point)) && escapeLatex(`q${String.fromCodePoint(point)}`).missing.length === 0)),
  table: Object.fromEntries(UNICODE_LATEX), encodingBound: Object.fromEntries(ENCODING_BOUND),
});

/** Modules whose constants are part of the format. */
const MODULES = [
  "document/fold", "document/text", "document/anchor", "document/value", "document/cm", "document/derive", "document/lint", "document/numbers", "document/units", "document/segment", "document/whole", "document/verdicts",
  "document/latex", "document/bibtex", "document/model", "document/view",
  "registry/text", "registry/title", "registry/names", "registry/venues", "registry/work", "registry/identity", "registry/status", "registry/snapshot", "registry/questions", "registry/answers", "registry/records",
] as const;

/** Constants that stand in a file of their own, or that no rule of the format needs. */
const ELSEWHERE: ReadonlySet<string> = new Set(["SPACES", "LOOKALIKES", "LINES", "UNICODE_LATEX", "ENCODING_BOUND", "ASCII", "TEXT", "MATH", "FORMULA_LETTERS", "SMALL_WORDS"]);

/** Type stripping is what lets this look into a module; Bun 1.4 does not have it. */
export const canReadConstants = typeof module.stripTypeScriptTypes === "function";

/** The constants of a module, exported or not: the module is loaded a second time with one more line that hands them out. */
async function constantsOf(name: string): Promise<Record<string, unknown>> {
  const path = join(import.meta.dirname, "../../../kernel/src", `${name}.ts`);
  const code = module.stripTypeScriptTypes(readFileSync(path, "utf8")).replaceAll(/(?<= from ")\.[^"]+(?=")/g, (relative) => new URL(relative, pathToFileURL(path)).href).replaceAll(/(?<= from ")@keraia\/schema(?=")/g, import.meta.resolve("@keraia/schema"));
  const names = [...code.matchAll(/^(?:export )?const (?:([A-Z][A-Z0-9_]*)\b|\[([A-Z][A-Z0-9_, ]*)\] =)/gm)].flatMap(([, one, several]) => one ?? several!.split(/,\s*/));
  if (names.length === 0) return {};
  const loaded = (await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(`${code}\nexport const constantsOfThisModule = { ${names.join(", ")} };`)}`)) as { constantsOfThisModule: Record<string, unknown> };
  return loaded.constantsOfThisModule;
}

function plain(value: unknown): unknown {
  if (value instanceof RegExp) return { pattern: value.source, flags: value.flags };
  if (value instanceof Map) return Object.fromEntries([...value].map(([key, item]) => [String(key), plain(item)]));
  if (value instanceof Set) return [...value].map(plain);
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]));
  return typeof value === "function" ? undefined : value;
}

async function constants(): Promise<Record<string, unknown>> {
  const found: Record<string, unknown> = {
    about: "Constants of the kernel by module and name, as docs/bundle-format/ refers to them. Patterns are regular expressions of ECMAScript 2024. Large tables stand in files of their own.",
  };
  for (const name of MODULES) {
    const values = Object.entries(await constantsOf(name)).map(([key, value]) => [key, plain(value)] as const).filter(([key, value]) => value !== undefined && !ELSEWHERE.has(key));
    if (values.length > 0) found[name.replace("/", ".")] = Object.fromEntries(values);
  }
  return found;
}

export async function tables(): Promise<Files> {
  const files: Files = new Map([["tables/unicode.json", pretty(unicode())], ["tables/fold.json", pretty(fold())], ["tables/latex.json", pretty(latex())], ["tables/keraia-review.sty", text(reviewStyle())], ["tables/keraia-unicode.sty", text(unicodeStyle())]]);
  if (canReadConstants) files.set("tables/constants.json", pretty(await constants()));
  return files;
}
