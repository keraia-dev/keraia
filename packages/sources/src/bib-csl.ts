// SPDX-License-Identifier: AGPL-3.0-only

import { type CslItem, type CslName, findArxivId, lookUp, personFromName, statedDoi } from "@keraia/kernel/registry";
import type { BibEntry } from "./bibtex.ts";
import { latexToText } from "./latex.ts";

const TYPES: Readonly<Record<string, string>> = {
  article: "article-journal", periodical: "periodical", inproceedings: "paper-conference", conference: "paper-conference", proceedings: "book", mvproceedings: "book", book: "book", mvbook: "book", booklet: "book", collection: "book", manual: "report",
  inbook: "chapter", incollection: "chapter", inreference: "entry-encyclopedia", phdthesis: "thesis", mastersthesis: "thesis", thesis: "thesis", techreport: "report", report: "report", online: "webpage", electronic: "webpage", www: "webpage",
  software: "software", dataset: "dataset", patent: "patent", unpublished: "manuscript",
};
/** Fields whose text goes over unchanged except for the TeX. */
const TEXTS: readonly (readonly [keyof CslItem & string, readonly string[]])[] = [
  ["publisher", ["publisher", "school", "institution", "organization"]], ["volume", ["volume"]], ["issue", ["number", "issue"]], ["page", ["pages"]], ["edition", ["edition"]], ["ISBN", ["isbn"]], ["ISSN", ["issn"]],
  ["collection-title", ["series"]], ["publisher-place", ["address", "location"]],
];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** The entry as CSL-JSON. What cannot be read is left out, so a check sees less and never something invented. */
export function bibtexToCsl({ type, fields }: BibEntry): CslItem {
  // `\ufffd` marks text in an unknown encoding.
  const raw = (...names: string[]) => names.map((name) => fields.get(name)).find((value) => value !== undefined && value !== "" && !value.includes("\ufffd"));
  const text = (...names: string[]) => { const value = raw(...names); return value === undefined ? undefined : latexToText(value) || undefined; };
  const verbatim = (name: string) => raw(name)?.replace(/^\\url\s*/, "").replace(/\{(\\?[^{}\\])\}/g, "$1").replace(/\\([_%&#~{}])/g, "$1").replace(/^\{(.*)\}$/, "$1").trim();

  const url = verbatim("url") ?? /https?:\/\/[^\s{}]+/.exec(raw("howpublished", "note") ?? "")?.[0];
  const doi = statedDoi(verbatim("doi") ?? "");
  const [title, subtitle, container, notes] = [text("title"), text("subtitle"), text("booktitle", "journal", "journaltitle"), text("howpublished", "note")];
  const arxiv = arxivOf(raw("eprint"), raw("archiveprefix", "eprinttype"), raw("volume"), url, container, notes);
  const [author, editor] = [parseNames(raw("author") ?? ""), parseNames(raw("editor") ?? "")];
  const issued = dateOf(raw("date") ?? raw("year"), raw("month"));
  const cslType = lookUp(TYPES, type) ?? (arxiv ? "article" : url !== undefined ? "webpage" : "document");

  const item: CslItem = { type: arxiv && cslType === "webpage" ? "article" : cslType };
  if (title !== undefined) item.title = subtitle === undefined ? title : `${title}: ${subtitle}`;
  if (author.length > 0) item.author = author;
  if (editor.length > 0) item.editor = editor;
  if (issued) item.issued = issued;
  if (container !== undefined) item["container-title"] = container;
  for (const [key, names] of TEXTS) {
    const value = text(...names);
    if (value !== undefined) (item as unknown as Record<string, string>)[key] = value;
  }
  if (doi !== undefined) item.DOI = doi;
  if (url !== undefined) item.URL = url;
  if (arxiv) { item.archive = "arXiv"; item.archive_location = arxiv; }
  if (notes !== undefined && notes !== url) item.note = notes;
  return item;
}

/** `1706.03762v5`, from the field for it or from any other place people use. */
function arxivOf(eprint: string | undefined, archive: string | undefined, volume: string | undefined, ...others: (string | undefined)[]): string | undefined {
  const written = (eprint ?? "").replace(/^.*(?:arxiv\.org\/(?:abs|pdf)\/|arxiv:)/i, "").trim();
  const own = eprint !== undefined && (archive === undefined ? /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?$/.test(written) || /arxiv/i.test(eprint) : /arxiv/i.test(archive)) ? `arXiv:${written}` : undefined;
  const found = [own, /^abs\//.test(volume ?? "") ? volume : undefined, ...others].map((text) => findArxivId(text ?? "")).find((id) => id !== undefined);
  return found && `${found.id}${found.version === undefined ? "" : `v${found.version}`}`;
}

function dateOf(value: string | undefined, month: string | undefined): CslItem["issued"] | undefined {
  const [, year, second, day] = /(?<!\d)(\d{4})(?!\d)(?:-(\d{2})(?:-(\d{2}))?)?/.exec(value ?? "") ?? [];
  if (year === undefined) return undefined;
  const named = MONTHS.indexOf((month ?? "").replace(/[^A-Za-z]/g, "").slice(0, 3).toLowerCase()) + 1;
  const parts = [Number(year), second !== undefined ? Number(second) : named || (/^\d{1,2}$/.test(month ?? "") ? Number(month) : 0), Number(day ?? 0)];
  return { "date-parts": [parts.slice(0, parts.indexOf(0) < 0 ? 3 : parts.indexOf(0))] };
}

const OTHERS = /^(?:others|et\.?\s+al\.?)$/i;

/** Splits at words outside braces, so `{Barnes and Noble}` stays one name. */
function splitOutsideBraces(text: string, separator: RegExp): string[] {
  const parts: string[] = [];
  let [depth, start] = [0, 0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") depth++;
    if (text[i] === "}") depth--;
    if (depth > 0) continue;
    separator.lastIndex = i;
    const found = separator.exec(text);
    if (!found || found[0] === "") continue;
    parts.push(text.slice(start, i));
    i = separator.lastIndex - 1;
    start = i + 1;
  }
  return [...parts, text.slice(start)].map((part) => part.trim()).filter((part) => part !== "");
}

const INITIALS = /^(?:\p{Lu}\p{Ll}?\.?[\s~-]*){1,4}$/u;
const SURNAME_AND_INITIALS = /^\p{L}[\p{L}'’\s-]*\p{Ll}\s\p{Lu}{1,3}$/u;

/** Lists with commas in the place of `and`: `John Smith, Jane Doe, Bob Lee`, `Smith J, Doe K`, `Smith, J., Doe, K.` */
function splitAtCommas(name: string, isAlone: boolean): string[] {
  const parts = splitOutsideBraces(name, /\s*,\s*/y);
  if (parts.length > 1 && parts.every((part) => SURNAME_AND_INITIALS.test(part))) return parts;
  if (parts.length % 2 === 0 && parts.every((part, i) => INITIALS.test(part) === (i % 2 === 1))) return parts.filter((_, i) => i % 2 === 0).map((family, i) => `${family}, ${parts[2 * i + 1]}`);
  // `García Márquez, Gabriel José` is one person, `John Smith, Jane Doe and Bob Lee` are three.
  const isList = parts.length > 2 || (parts.length === 2 && isAlone && !/^\p{Ll}/u.test(name));
  return isList && parts.every((part) => /\S\s+\S/.test(part)) ? parts : [name];
}

/** Author lists as BibTeX defines them, and as people write them: with commas, semicolons, `&` and `et al.` */
export function parseNames(field: string): CslName[] {
  const flat = field.replace(/\s+/g, " ").trim();
  // Only the end is searched: the pattern is slow on long texts.
  const end = Math.max(0, flat.length - 40);
  const cut = /(?:^|[\s,~]+|\sand\s+)et\.?[\s~]+al\.?$/i.exec(flat.slice(end));
  const text = cut ? flat.slice(0, end + cut.index) : flat;
  let names = splitOutsideBraces(text, /\s(?:and|AND|\\?&)\s/y);
  if (names.length === 1 && text.includes(";")) names = splitOutsideBraces(text, /\s?;\s?/y);
  names = names.map((name) => name.replace(/(?<!,),$/, ""));
  // One name with a comma among others without: that one is a list itself.
  const isAlone = names.length > 1 && names.filter((name) => name.includes(",")).length === 1;
  const people = names.flatMap((name) => splitAtCommas(name, isAlone)).map((name): CslName => {
    if (OTHERS.test(name)) return { literal: "others" };
    const plain = latexToText(name);
    return /^\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}$/.test(name) && !/^\{\\/.test(name) ? { literal: plain } : personFromName(plain);
  });
  return cut ? [...people, { literal: "others" }] : people;
}
