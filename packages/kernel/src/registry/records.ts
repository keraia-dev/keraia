// SPDX-License-Identifier: AGPL-3.0-only

// What each registry's record says, in the terms of `WorkRecord`. Registry data is untrusted
// and full of holes: a missing field is left out, never guessed.

import type { SourceId } from "@keraia/schema";
import { type XmlElement, xmlChildren, xmlText } from "../core/index.ts";
import { type Person, personFromName } from "./names.ts";
import { formsOfTitle, lookUp, plainText } from "./text.ts";
import { noticeInTitle } from "./title.ts";
import { type Notice, type WorkKind, type WorkRecord, arxivIdOf, cslItem, findArxivId, findDoi, isCloneDoi, sourceIdOf } from "./work.ts";

export type Json = Record<string, unknown>;
export const object = (value: unknown): Json => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {});
export const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);
const string = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);
const strings = (value: unknown): string[] => array(value).map(string).filter((text) => text !== undefined);
const yearsIn = (values: unknown[]): number[] => [...new Set(values.map((value) => Number(typeof value === "string" ? value.slice(0, 4) : value)).filter((year) => Number.isInteger(year) && year > 1000 && year < 3000))].sort();
const doiId = (text: unknown): SourceId[] => { const doi = findDoi(string(text) ?? ""); return doi === undefined ? [] : [sourceIdOf(doi)]; };
const kindOf = (kinds: Readonly<Record<string, WorkKind>>, type: unknown): WorkKind => lookUp(kinds, String(type).toLowerCase()) ?? "other";
const titleNotice = (titles: string[]): Notice[] => titles.map(noticeInTitle).filter((effect) => effect !== undefined).slice(0, 1).map((effect) => ({ effect, type: "title" }));

const unlessAlone = (authors: readonly Person[]): true | undefined => (authors.length === 1 ? undefined : true);

export const isClone = (work: WorkRecord): boolean => work.ids.some((id) => id.startsWith("doi:") && isCloneDoi(id.slice(4)));

const CROSSREF_KINDS: Record<string, WorkKind> = {
  "journal-article": "article", "proceedings-article": "conference", "posted-content": "preprint", book: "book", monograph: "book", "edited-book": "book", "reference-book": "book", "book-set": "book",
  "book-chapter": "chapter", "book-section": "chapter", "book-part": "chapter", "reference-entry": "chapter", dissertation: "thesis", report: "report", "report-component": "report", standard: "report",
};
const CROSSREF_NOTICES: Record<string, Notice["effect"]> = {
  retraction: "retracted", retration: "retracted", retracion: "retracted", withdrawal: "withdrawn", withdrawn: "withdrawn", removal: "withdrawn", reinstatement: "reinstated",
  partial_retraction: "concern", expression_of_concern: "concern", concern: "concern",
  correction: "correction", corrigendum: "correction", erratum: "correction", addendum: "correction", clarification: "correction", corrected_article: "correction",
  new_version: "none", new_edition: "none", update: "none",
};

export function crossrefWork(message: Json): WorkRecord {
  const [titles, subtitles] = [strings(message["title"]).flatMap(formsOfTitle), strings(message["subtitle"])];
  const event = string(object(message["event"])["name"]);
  const venues = [...strings(message["container-title"]), ...strings(message["short-container-title"]), ...strings(event)];
  const dates = ["issued", "published-print", "published-online"].map((name) => cslItem({ issued: message[name] }).issued?.["date-parts"][0]?.[0]);
  const related = (name: string) => array(object(message["relation"])[name]).flatMap((link) => (String(object(link)["id-type"]).toLowerCase() === "doi" ? doiId(object(link)["id"]) : []));
  const people = cslItem({ author: message["author"], editor: message["editor"] });
  const ids = doiId(message["DOI"]);
  // The record of a notice bears the title of the article it is about.
  const isNotice = array(message["update-to"]).some((update) => doiId(object(update)["DOI"])[0] !== ids[0]);
  return {
    registry: "crossref", ids, kind: kindOf(CROSSREF_KINDS, message["type"]),
    titles: [...titles, ...subtitles.flatMap((subtitle) => titles.slice(0, 1).map((title) => `${title}: ${subtitle}`)), ...strings(message["original-title"])],
    authors: people.author ?? [], authorsComplete: unlessAlone(people.author ?? []), editors: people.editor ?? [],
    // A meeting's own year stands in its name, whatever date the publisher deposited.
    years: yearsIn([...dates, ...venues.flatMap((venue) => venue.match(/(?<!\d)(?:19|20)\d\d(?!\d)/g) ?? [])]), venues,
    notices: [...array(message["updated-by"]).map(object).map((update): Notice => {
      const type = String(update["type"]).toLowerCase().replace(/[\s-]+/g, "_");
      const [date, doi, record] = [string(object(update["updated"])["date-time"])?.slice(0, 10), findDoi(string(update["DOI"]) ?? ""), string(update["record-id"])];
      return { effect: lookUp(CROSSREF_NOTICES, type) ?? "unknown", type, ...(date !== undefined && { date }), ...(doi !== undefined && { doi }), ...(record !== undefined && { record }) };
    }), ...(isNotice ? [] : titleNotice(titles))],
    published: related("is-preprint-of"), preprints: related("has-preprint"),
  };
}

const DATACITE_KINDS: Record<string, WorkKind> = { preprint: "preprint", journalarticle: "article", conferencepaper: "conference", book: "book", bookchapter: "chapter", dissertation: "thesis", report: "report" };

export function dataciteWork(data: Json): WorkRecord {
  const record = object(data["attributes"]);
  const doi = findDoi(string(record["doi"]) ?? "");
  const titles = array(record["titles"]).flatMap((title) => strings(object(title)["title"]));
  const dates = array(record["dates"]).map(object).map((date) => ({ type: String(date["dateType"]), date: string(date["date"]) ?? "" }));
  const submitted = dates.filter(({ type }) => type === "Submitted");
  const authors = array(record["creators"]).map(object).flatMap((creator): Person[] => {
    const [family, given, name] = [string(creator["familyName"]), string(creator["givenName"]), string(creator["name"])];
    if (family !== undefined) return [{ family, ...(given !== undefined && { given }) }];
    return name === undefined ? [] : [creator["nameType"] === "Organizational" ? { literal: name } : personFromName(name)];
  });
  const isArxiv = doi !== undefined && arxivIdOf(doi) !== undefined;
  const latest = Number(record["version"]);
  return {
    registry: "datacite", ids: doi === undefined ? [] : [sourceIdOf(doi)], kind: kindOf(DATACITE_KINDS, object(record["types"])["resourceTypeGeneral"]), titles,
    authors, authorsComplete: isArxiv || unlessAlone(authors), editors: [],
    years: yearsIn([record["publicationYear"], ...dates.filter(({ type }) => ["Submitted", "Issued", "Available"].includes(type)).map(({ date }) => date)]),
    venues: [...strings(object(record["container"])["title"]), ...strings(record["publisher"])],
    // A preprint can be withdrawn and then replaced by a new version.
    notices: [...dates.filter(({ type, date }) => type === "Withdrawn" && !submitted.some((later) => later.date > date)).map(({ type, date }): Notice => ({ effect: "withdrawn", type, date: date.slice(0, 10) })), ...titleNotice(titles)],
    published: isArxiv ? array(record["relatedIdentifiers"]).map(object).filter((link) => link["relationType"] === "IsVersionOf" && link["relatedIdentifierType"] === "DOI").flatMap((link) => doiId(link["relatedIdentifier"])) : [],
    preprints: [], ...(isArxiv && latest > 0 && { latest }),
  };
}

const OPENALEX_KINDS: Record<string, WorkKind> = {
  article: "article", review: "article", letter: "article", editorial: "article", "data-paper": "article", "book-review": "article", "conference-paper": "conference", "conference-abstract": "conference", preprint: "preprint", book: "book", "book-chapter": "chapter", "reference-entry": "chapter", dissertation: "thesis", report: "report", standard: "report",
};

export function openalexWork(record: Json): WorkRecord {
  const place = object(record["primary_location"]);
  const source = object(place["source"]);
  const arxiv = findArxivId(string(object(record["ids"])["arxiv"]) ?? "");
  const own = /W\d+$/.exec(string(record["id"]) ?? "")?.[0];
  const doi = doiId(record["doi"] ?? record["external_id"]);
  const preprint: SourceId[] = arxiv === undefined ? [] : [`arxiv:${arxiv.id}`];
  const openalex: SourceId[] = own === undefined ? [] : [`openalex:${own}`];
  const outside = doi.filter((id) => id.startsWith("doi:"));
  const authors = array(record["authorships"]).map(object).flatMap((authorship) => strings(object(authorship["author"])["display_name"]).concat(strings(authorship["raw_author_name"])).slice(0, 1).map(personFromName));
  const titles = strings(record["display_name"]).flatMap(formsOfTitle);
  const places = array(record["locations"]).flatMap((one) => doiId(object(one)["landing_page_url"])).filter((id) => !doi.includes(id) && !preprint.includes(id));
  return {
    registry: "openalex", ids: [...new Set([...doi, ...preprint, ...openalex])], kind: kindOf(OPENALEX_KINDS, record["type"]), titles,
    authors, authorsComplete: unlessAlone(authors), editors: [], years: yearsIn([record["publication_year"]]),
    venues: [...strings(source["display_name"]), ...strings(place["raw_source_name"])],
    notices: [...(record["is_retracted"] === true ? [{ effect: "retracted", type: "is_retracted" } as const] : record["is_pulled"] === true ? [{ effect: "withdrawn", type: "is_pulled" } as const] : []), ...titleNotice(titles)],
    published: preprint.length > 0 && place["version"] === "publishedVersion" ? (outside.length > 0 ? outside : openalex) : [], preprints: preprint, ...(places.length > 0 && { covers: [...new Set(places)] }),
  };
}

const DBLP_KINDS: Record<string, WorkKind> = { "journal articles": "article", "conference and workshop papers": "conference", "informal and other publications": "preprint", "books and theses": "book", "parts in books or collections": "chapter", "reference works": "chapter" };

export function dblpWork(hit: Json): WorkRecord {
  const info = object(hit["info"]);
  const key = string(info["key"]);
  const arxiv = /^abs\/(.+)$/.exec(string(info["volume"]) ?? "")?.[1];
  const ids: SourceId[] = [...(arxiv === undefined ? doiId(info["doi"]) : [`arxiv:${arxiv}`]), ...(key === undefined ? [] : [`dblp:${key}`])];
  const names = array(object(info["authors"])["author"]).flatMap((author) => strings(object(author)["text"]));
  return {
    registry: "dblp", ids, kind: key?.startsWith("phd/") || key?.startsWith("ms/") ? "thesis" : kindOf(DBLP_KINDS, info["type"]), titles: strings(info["title"]).map((title) => plainText(title).replace(/\.$/, "")),
    // Newer records end with this name after twenty authors.
    authors: names.filter((name) => name !== "et al.").map(personFromName), authorsComplete: !names.includes("et al."), editors: [],
    years: yearsIn([info["year"]]), venues: strings(info["venue"]), notices: [], published: [], preprints: [],
  };
}

const collapsed = (element: XmlElement, name: string): string[] => xmlChildren(element, name).map((child) => xmlText(child).replace(/\s+/g, " ").trim()).filter((text) => text !== "");

/** An entry of arXiv's Atom feed. Errors come as entries too, but their ID is not one of a paper. */
export function arxivWork(entry: XmlElement): WorkRecord | undefined {
  const id = findArxivId(collapsed(entry, "id")[0] ?? "");
  if (id === undefined) return undefined;
  return {
    registry: "arxiv", ids: [`arxiv:${id.id}`], kind: "preprint", titles: collapsed(entry, "title"), authors: xmlChildren(entry, "author").flatMap((author) => collapsed(author, "name").map(personFromName)),
    authorsComplete: true, editors: [], years: yearsIn([...collapsed(entry, "published"), ...collapsed(entry, "updated")]), venues: ["arXiv", ...collapsed(entry, "arxiv:journal_ref")],
    notices: [], published: collapsed(entry, "arxiv:doi").flatMap(doiId), preprints: [], ...(id.version !== undefined && { latest: id.version }),
  };
}

/** The `arXivRaw` form of OAI-PMH. A withdrawn paper ends in a version without a source. */
export function arxivHistory(raw: XmlElement): WorkRecord {
  const versions = xmlChildren(raw, "version");
  const last = versions.at(-1);
  const withdrawn = last !== undefined && (collapsed(last, "source_type").includes("I") || /^0\s*kb$/i.test(collapsed(last, "size")[0] ?? ""));
  const dates = versions.flatMap((version) => collapsed(version, "date")).map((date) => Date.parse(date)).filter(Number.isFinite).map((date) => new Date(date).toISOString().slice(0, 10));
  const [license] = collapsed(raw, "license");
  return {
    registry: "arxiv", ids: collapsed(raw, "id").map((id): SourceId => `arxiv:${id}`), kind: "preprint", titles: collapsed(raw, "title"),
    // "A. One (Somewhere), B. Two and C. Three"
    authors: (collapsed(raw, "authors")[0] ?? "").replace(/\([^()]*\)/g, "").split(/,\s*and\s+|,|\s+and\s+/).map((name) => name.trim()).filter((name) => name !== "").map(personFromName),
    authorsComplete: true, editors: [], years: yearsIn(dates), venues: ["arXiv", ...collapsed(raw, "journal-ref")],
    notices: withdrawn ? [{ effect: "withdrawn", type: "withdrawn", ...(dates.length > 0 && { date: dates.at(-1)! }) }] : [],
    published: collapsed(raw, "doi").flatMap(doiId), preprints: [], latest: versions.length, ...(license !== undefined && { license }),
  };
}
