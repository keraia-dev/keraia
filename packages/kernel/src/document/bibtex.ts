// SPDX-License-Identifier: AGPL-3.0-only

// BibTeX from CSL-JSON and from nothing else (spec 6.7). The records come from registries, so they are data to be
// escaped like any other text: no field can end early, open a command or start another entry.

import type { SourceId } from "@keraia/schema";
import { type CslItem, type CslName, arxivIdOf, cslItem, fold, plainText } from "../registry/index.ts";
import { escapeLatex } from "./latex.ts";
import { tidy } from "./text.ts";

/** Words a key does not begin the title with, in the languages of most bibliographies. */
const SMALL_WORDS = new Set("a an the on of in for to and or with from by at as is are be do does can how what why when where which who towards toward via der die das ein eine zur zum le la les un une des el los las una il lo".split(" "));

const TYPES: Readonly<Record<string, string>> = {
  "article-journal": "article", "article-magazine": "article", "article-newspaper": "article", review: "article",
  "paper-conference": "inproceedings", book: "book", chapter: "incollection", "entry-encyclopedia": "incollection", thesis: "phdthesis", report: "techreport",
};

const text = (value: string | undefined): string => tidy(plainText(value ?? ""));
/** For numbers of volumes and pages: in "15_suppl" or "1_2" the line is no subscript. */
const literal = (value: string | undefined): string => tidy(value ?? "");
const ascii = (value: string): string => fold(value).replaceAll(/[^a-z0-9]/g, "");
const nameOf = (name: CslName | undefined): string => (name === undefined ? "" : text("literal" in name ? name.literal : name.family));
const yearOf = ({ issued }: CslItem): string => { const year = issued?.["date-parts"][0]?.[0]; return year !== undefined && year >= 1000 && year <= 2999 ? String(year) : ""; };

/** `<family name><year><first significant word>`, or with the next free letter if other works have the key. */
export function bibKey(record: unknown, taken: ReadonlySet<string>): string {
  const csl = cslItem(record);
  const words = text(csl.title).split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => ascii(word) !== "");
  const word = words.find((word) => !SMALL_WORDS.has(word.toLowerCase())) ?? words[0] ?? "";
  const name = [nameOf(csl.author?.[0]), nameOf(csl.editor?.[0]), text(csl.publisher)].map(ascii).find((found) => found !== "") ?? "";
  const joined = `${name}${yearOf(csl)}${ascii(word)}`.slice(0, 60);
  const base = /^[a-z]/.test(joined) ? joined : `x${joined}`;
  for (let i = 1; ; i++) {
    const key = i === 1 ? base : `${base}${letters(i)}`;
    if (!taken.has(key)) return key;
  }
}
/** 2 is `b`, 26 is `z`, 27 is `za`: every key ends in letters that no shorter suffix has. */
const letters = (i: number): string => (i <= 26 ? String.fromCharCode(96 + i) : `z${letters(i - 26)}`);

export interface BibEntry { tex: string; missing: string[] }

/** `accessed` is the day a web page was read. */
export function bibEntry(source: SourceId, key: string, record: unknown, accessed?: string): BibEntry {
  const csl = cslItem(record);
  const missing = new Set<string>();
  const escape = (value: string) => { const escaped = escapeLatex(value, true); for (const code of escaped.missing) missing.add(code); return escaped.tex; };
  const field = (value: string | undefined) => escape(text(value));
  const number = (value: string | undefined) => escape(literal(value));
  const title = text(csl.title).split(" ").map((word) => { const tex = escape(word); return isFixed(word, tex) ? `{${tex}}` : tex; }).join(" ");

  const doi = source.startsWith("doi:") ? source.slice(4) : undefined;
  const arxiv = source.startsWith("arxiv:") ? source.slice(6) : doi && arxivIdOf(doi);
  const web = source.startsWith("url:") ? source.slice(4) : undefined;
  const type = arxiv !== undefined || web !== undefined ? "misc" : (TYPES[csl.type] ?? "misc");
  const url = arxiv !== undefined ? `https://arxiv.org/abs/${arxiv}` : doi !== undefined ? `https://doi.org/${doi}` : (web ?? csl.URL);
  const link = url !== undefined && /^https?:\/\//i.test(url) ? verbatim(url.replace(/#.*$/s, "")) : "";
  const container = field(csl["container-title"]);
  const publisher = field(csl.publisher);

  const fields: [name: string, value: string][] = [
    ["author", (csl.author ?? []).map((name) => person(name, escape)).join(" and ")],
    ["title", title],
    ["editor", type === "book" || type === "incollection" ? (csl.editor ?? []).map((name) => person(name, escape)).join(" and ") : ""],
    ["journal", type === "article" ? container : ""],
    ["booktitle", type === "inproceedings" || type === "incollection" ? container || field(csl["event-title"]) : ""],
    ["series", type === "misc" ? "" : field(csl["collection-title"])],
    ["volume", type === "misc" ? "" : number(csl.volume)],
    ["number", type === "article" ? number(csl.issue ?? csl.number) : type === "techreport" ? number(csl.number ?? csl.issue) : ""],
    ["pages", type === "misc" ? "" : literal(csl.page).split(/\s*[-\u2010-\u2015]+\s*/).map(escape).join("--")],
    ["edition", type === "book" ? number(csl.edition) : ""],
    [type === "phdthesis" ? "school" : type === "techreport" ? "institution" : "publisher", arxiv !== undefined ? "" : publisher],
    ["address", type === "misc" ? "" : field(csl["publisher-place"])],
    ["year", yearOf(csl)],
    ["eprint", arxiv === undefined ? "" : verbatim(arxiv)],
    ["archivePrefix", arxiv === undefined ? "" : "arXiv"],
    ["doi", doi === undefined ? "" : verbatim(doi)],
    ["howpublished", web === undefined || link === "" ? "" : `\\url{${link}}`],
    ["url", web === undefined ? link : ""],
    ["note", accessed === undefined ? "" : `Accessed ${accessed}`],
  ];
  return { tex: `@${type}{${key},\n${fields.filter(([, value]) => value !== "").map(([name, value]) => `  ${name} = {${value}},\n`).join("")}}\n`, missing: [...missing] };
}

/** Styles change the case of titles. A word with capitals inside, or of capitals only, is a name and keeps them; `\mathbb{R}` and `\keraiaU{5B57}` would break. */
const isFixed = (word: string, tex: string): boolean => /\\(?:ensuremath|keraiaU)\{/.test(tex) || (/\p{Lu}/u.test(word) && (/.\p{Lu}/u.test(word) || !/\p{Ll}/u.test(word)));

function person(name: CslName, escape: (value: string) => string): string {
  // Braces keep a comma or the word "and" from splitting the name.
  const part = (value: string) => (/,|\band\b/i.test(value) ? `{${escape(value)}}` : escape(value));
  if ("literal" in name) return `{${escape(text(name.literal))}}`;
  const given = text(name.given);
  return given === "" ? `{${escape(text(name.family))}}` : `${part(text(name.family))}, ${part(given)}`;
}

/** For fields that styles print or link without reading TeX: what could end or change the field is percent-encoded. */
const verbatim = (value: string): string =>
  value.replaceAll(/%(?![0-9A-Fa-f]{2})|[^!$%&'()*+,\-./0-9:;<=>?@A-Z[\]_a-z]/gu, (c) => (c === "~" ? "%7E" : encodeURIComponent(c.isWellFormed() ? c : "\ufffd")));
