// SPDX-License-Identifier: AGPL-3.0-only

import type { RegistryName, SourceId } from "@keraia/schema";
import type { Person } from "./names.ts";
import { decodeEntities, lookUp, plainText } from "./text.ts";
import { isTranslated } from "./title.ts";
import { venueSeries } from "./venues.ts";

export type WorkKind = "article" | "conference" | "preprint" | "book" | "chapter" | "thesis" | "report" | "other";

/** What a registry says about later events in the life of a work. `unknown`: a type this version does not know. */
export interface Notice {
  effect: "retracted" | "withdrawn" | "reinstated" | "concern" | "correction" | "none" | "unknown";
  /** As the registry spells it. */
  type: string;
  date?: string;
  /** The notice itself. */
  doi?: string;
  /** Number in the Retraction Watch database, which a reader can look up without the registry. */
  record?: string;
}

/** One record of one registry, reduced to what the checks compare. */
export interface WorkRecord {
  registry: RegistryName;
  ids: SourceId[];
  kind: WorkKind;
  /** The main title first, then the ones with subtitles and in other languages. */
  titles: string[];
  authors: Person[];
  /** `false`: the registry cut the list. `undefined`: it has one author, and its publishers often name no more than the first. */
  authorsComplete: boolean | undefined;
  editors: Person[];
  /** Every year the registry gives: online, in print, of each version. */
  years: number[];
  venues: string[];
  notices: Notice[];
  /** Other forms of the same work, as the registry links them. */
  published: SourceId[];
  preprints: SourceId[];
  /** Latest version of a preprint. */
  latest?: number;
  /** URL of the license, where arXiv states it. No check depends on it. */
  license?: string;
  /** Other DOIs for which the registry answers with this record. Not a statement that they are the same work. */
  covers?: SourceId[];
}

/** What a bibliography entry or a source's CSL-JSON says the work is. */
export interface ClaimedWork {
  /** The identifiers it states, in lower case; an arXiv ID stands here as its DataCite DOI, and a short DOI as it is. */
  dois: string[];
  /** For the address of a publisher's page: every DOI it may contain, the longest first. */
  links: string[][];
  /** Identifiers in the middle of a note. They may be those of other works. */
  mentions: string[];
  /** The version of the preprint the entry names. */
  arxivVersion?: number;
  title?: string;
  authors: Person[];
  /** The list ends in "and others". */
  truncated: boolean;
  editors: Person[];
  year?: number;
  venue?: string;
  kind: WorkKind;
  /** `To appear`, `in press`: the year is that of the manuscript. */
  isForthcoming?: true;
  /** `(in Chinese)`: no registry has the work under this title. */
  isTranslated?: true;
  /** The note of an entry without a title. For a reference that nobody could take apart it is the whole text. */
  text?: string;
}

// ---- identifiers ----

const ARXIV_DOI = "10.48550/arxiv.";
/** The prefix for examples. The ACM Digital Library numbers works with it that have no DOI, and its exports and DBLP repeat that. */
const PLACEHOLDER = "10.5555/";
const lowerAscii = (text: string): string => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/** The first DOI in a text or a URL, in lower case and without the version some people add to an arXiv DOI. */
export function findDoi(text: string): string | undefined {
  // Longer ones do not occur, and what stands behind a DOI can be anything.
  let found = /10\.\d{4,9}(?:\.\d+)*\/\S{1,400}/.exec(decodeUri(decodeEntities(text)).replaceAll("\\_", "_"))?.[0];
  if (found === undefined) return undefined;
  if (/^\s*https?:/i.test(text)) found = found.replace(/[?#].*$|\/(?:full|pdf|abstract|epdf|html)\/?$/, "");
  for (let trimmed = ""; trimmed !== found;) {
    trimmed = found;
    found = found.replace(/[.,;:'"”*]+$/, "");
    for (const [open, close] of ["()", "[]", "{}", "<>"] as unknown as [string, string][]) if (found.endsWith(close) && found.split(close).length > found.split(open).length) found = found.slice(0, -1);
  }
  const doi = lowerAscii(found);
  if (doi.startsWith(PLACEHOLDER)) return undefined;
  return doi.startsWith(ARXIV_DOI) ? doi.replace(/v\d+$/, "") : doi.endsWith("/") ? undefined : doi;
}

/** A DOI as shortdoi.org abbreviates it (`10/gfgzf7`). Only in a field for identifiers: elsewhere it can be a date or an issue. */
const findShortDoi = (text: string): string | undefined => /^(?:https?:\/\/(?:dx\.|www\.)?doi\.org\/|doi:\s*)?(10\/[a-z0-9]+)$/i.exec(text.trim())?.[1]?.toLowerCase();
export const isShortDoi = (doi: string): boolean => doi.startsWith("10/");
/** What the field for the DOI holds. */
export const statedDoi = (text: string): string | undefined => findDoi(text) ?? findShortDoi(text);

/** Publishers append to the DOI in the address of a page: `v1.full.pdf`, `/meta`, `/6137722`, `&type=printable`. Which part is the DOI only doi.org knows. */
function doisInAddress(url: string): string[] {
  const found: string[] = [];
  for (let doi = findDoi(url.replace(/&(?!lt;|gt;|amp;).*$/, "")); doi !== undefined && found.length < 6; doi = findDoi(doi.replace(/(?:(?<=\d)v\d+|[/.][^/.]*)$/, ""))) found.push(doi);
  return found;
}

/** The address of a resolver or of arXiv is the identifier itself. */
const isAddress = (text: string): boolean => /https?:/i.test(text) && !/https?:\/\/[^/]*\b(?:doi|arxiv)\b/i.test(text);
/** Whether a line says nothing but an identifier: `arXiv:1706.03762 [cs]`, `DOI: 10.1000/x`. */
const isBare = (line: string): boolean => !/\p{L}/u.test(line.replace(/\[[^\]]*\]|https?:\S+|10\.\d{4,9}\/\S+|\b[a-z-]+(?:\.[a-z]{2})?\/\d{7}|(?<=\d)v\d+\b|\b(?:arxiv|e?-?prints?|preprint|doi|available|at)\b/gi, ""));

function decodeUri(text: string): string {
  try {
    return /%[0-9a-f]{2}/i.test(text) ? decodeURIComponent(text) : text;
  } catch {
    return text;
  }
}

/** An arXiv ID, but only where the text says that it is one: digits alone could be anything. */
export function findArxivId(text: string): { id: string; version?: number } | undefined {
  const found = /(?:\barxiv\b[\s:./]*(?:org\/)?(?:(?:abs|pdf|html)\/)?|\b(?:abs|pdf|html)\/)(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v(\d{1,3}))?(?!\d)/i.exec(text);
  if (!found) return undefined;
  return { id: lowerAscii(found[1]!).replace(/\.[a-z]{2}\//, "/"), ...(found[2] !== undefined && { version: Number(found[2]) }) };
}

export const arxivDoi = (id: string): string => `${ARXIV_DOI}${id}`;
export const arxivIdOf = (doi: string): string | undefined => (doi.startsWith(ARXIV_DOI) ? doi.slice(ARXIV_DOI.length) : undefined);
/** The one spelling of a DOI as a source ID: arXiv's DOIs are arXiv IDs. */
export const sourceIdOf = (doi: string): SourceId => { const id = arxivIdOf(doi); return id === undefined ? `doi:${doi}` : `arxiv:${id}`; };
export const doiOfSource = (id: SourceId): string | undefined => (id.startsWith("doi:") ? id.slice(4) : id.startsWith("arxiv:") ? arxivDoi(id.slice(6)) : undefined);

/** A registrant that copies well-known works under new DOIs and dates. A search result from it proves nothing. */
export const isCloneDoi = (doi: string): boolean => doi.startsWith("10.65215/");

// ---- CSL-JSON ----

export type CslName = Person;

/** The part of CSL-JSON that Keraia reads. Everything else a registry sends (abstracts, references) stays out. */
export interface CslItem {
  type: string;
  title?: string;
  author?: Person[];
  editor?: Person[];
  issued?: { "date-parts": number[][] };
  "container-title"?: string;
  "collection-title"?: string;
  "event-title"?: string;
  publisher?: string;
  "publisher-place"?: string;
  volume?: string;
  issue?: string;
  page?: string;
  number?: string;
  edition?: string;
  genre?: string;
  version?: string;
  DOI?: string;
  URL?: string;
  ISBN?: string;
  ISSN?: string;
  archive?: string;
  archive_location?: string;
  note?: string;
  language?: string;
}

const CSL_TEXTS = ["container-title", "collection-title", "event-title", "publisher", "publisher-place", "volume", "issue", "page", "number", "edition", "genre", "version", "DOI", "URL", "ISBN", "ISSN", "archive", "archive_location", "note", "language"] as const;
/** Crossref and DataCite answer with their own type names instead of the ones CSL defines. */
const CSL_TYPES: Readonly<Record<string, string>> = {
  "journal-article": "article-journal", "proceedings-article": "paper-conference", "book-chapter": "chapter", "book-section": "chapter", "posted-content": "article", dissertation: "thesis",
  monograph: "book", "edited-book": "book", "reference-book": "book", "report-component": "report", standard: "standard", "journal": "periodical",
};

/** Reads CSL-JSON as registries and reference managers write it. Unknown keys and values of the wrong shape are left out. */
export function cslItem(value: unknown): CslItem {
  if (!isObject(value)) throw new TypeError("a CSL-JSON item is an object");
  const { type, title, author, editor, issued } = value;
  const [name, authors, editors, date] = [cslText(title), cslNames(author), cslNames(editor), cslDate(issued)];
  return {
    type: typeof type === "string" ? lookUp(CSL_TYPES, type) ?? type : "document", ...(name !== undefined && { title: name }), ...(authors.length > 0 && { author: authors }), ...(editors.length > 0 && { editor: editors }), ...(date && { issued: date }),
    ...Object.fromEntries(CSL_TEXTS.map((key) => [key, cslText(value[key])]).filter(([, text]) => text !== undefined)),
  };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function cslText(value: unknown): string | undefined {
  const first: unknown = Array.isArray(value) ? value[0] : value;
  const text = typeof first === "number" ? String(first) : typeof first === "string" ? first.trim() : "";
  return text === "" || !text.isWellFormed() ? undefined : text;
}

function cslNames(value: unknown): Person[] {
  return (Array.isArray(value) ? value : []).filter(isObject).flatMap((name): Person[] => {
    const [family, given, literal] = [cslText(name["family"]), cslText(name["given"]), cslText(name["literal"]) ?? cslText(name["name"])];
    if (family === undefined) return literal === undefined ? given === undefined ? [] : [{ literal: given }] : [{ literal }];
    const particle = cslText(name["non-dropping-particle"]) ?? cslText(name["dropping-particle"]);
    return [{ family: particle === undefined ? family : `${particle} ${family}`, ...(given !== undefined && { given }) }];
  });
}

function cslDate(value: unknown): CslItem["issued"] {
  if (!isObject(value)) return undefined;
  const parts = (Array.isArray(value["date-parts"]) ? value["date-parts"] : []).filter(Array.isArray)
    .map((date: unknown[]) => date.map(Number)).filter((date) => date.length > 0 && date.every((part) => Number.isSafeInteger(part) && part > 0));
  if (parts.length > 0) return { "date-parts": parts };
  const year = /(?<!\d)(\d{4})(?!\d)/.exec(cslText(value["raw"]) ?? cslText(value["literal"]) ?? "")?.[1];
  return year === undefined ? undefined : { "date-parts": [[Number(year)]] };
}

const CSL_KINDS: Readonly<Record<string, WorkKind>> = {
  "article-journal": "article", "article-magazine": "article", "article-newspaper": "article", review: "article", "paper-conference": "conference", speech: "conference",
  book: "book", chapter: "chapter", "entry-encyclopedia": "chapter", "entry-dictionary": "chapter", thesis: "thesis", report: "report",
};

const isOthers = (name: Person): boolean => /^(?:others|et\.? al\.?)$/i.test("literal" in name ? name.literal : name.given === undefined ? name.family : "");

/** Reads the claim out of an entry. Identifiers count wherever people put them, but not every one is stated as that of the work. */
export function claimedWork(csl: CslItem): ClaimedWork {
  const notes = (csl.note ?? "").split(/[\n;]/);
  const own = [csl.DOI, csl.URL, csl.archive_location, csl.number, csl["container-title"], ...notes.filter(isBare), csl.publisher].filter((text) => text !== undefined);
  const arxiv = own.map(findArxivId).filter((found) => found !== undefined);
  if (csl.archive && /^arxiv$/i.test(csl.archive) && csl.archive_location) arxiv.unshift(...[findArxivId(`arXiv:${csl.archive_location}`)].filter((found) => found !== undefined));
  const dois = [...[csl.DOI, csl.URL].map((text) => findShortDoi(text ?? "")), ...own.filter((text) => !isAddress(text)).map(findDoi), ...arxiv.map(({ id }) => arxivDoi(id))].filter((doi) => doi !== undefined);
  const links = own.filter((text) => isAddress(text) && findArxivId(text) === undefined).map(doisInAddress).filter((readings) => readings.length > 0 && !readings.some((doi) => dois.includes(doi)));
  const mentions = notes.filter((line) => !isBare(line)).flatMap((line) => [findDoi(line), findArxivId(line)]).filter((found) => found !== undefined).map((found) => (typeof found === "string" ? found : arxivDoi(found.id)));
  const version = arxiv.find(({ version }) => version !== undefined)?.version;
  const venue = csl["container-title"] ?? csl["event-title"];
  const year = csl.issued?.["date-parts"][0]?.[0];
  const authors = csl.author ?? [];
  // INSPIRE and others export a preprint as an article without a journal.
  const isPreprint = venue === undefined ? csl.type === "article" || (arxiv.length > 0 && (lookUp(CSL_KINDS, csl.type) ?? "article") === "article") : venueSeries(venue) === "arxiv" || /\bpreprint\b|\bbiorxiv\b|\bmedrxiv\b/i.test(venue);
  return {
    dois: [...new Set(dois)], links, mentions,
    ...(version !== undefined && { arxivVersion: version }),
    ...(csl.title !== undefined && { title: plainText(csl.title) }),
    authors: authors.filter((name) => !isOthers(name)),
    truncated: authors.some(isOthers),
    editors: csl.editor ?? [],
    ...(year !== undefined && { year }),
    ...(venue !== undefined && { venue }),
    kind: isPreprint ? "preprint" : lookUp(CSL_KINDS, csl.type) ?? "other",
    ...([venue ?? "", ...notes].some((text) => /\b(?:to appear|in press|forthcoming|accepted|submitted|under review|in preparation)\b/i.test(text)) && { isForthcoming: true }),
    ...([csl.title ?? "", ...notes].some(isTranslated) && { isTranslated: true }),
    ...(csl.title === undefined && csl.note !== undefined && { text: csl.note }),
  };
}
