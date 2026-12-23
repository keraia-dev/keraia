// SPDX-License-Identifier: AGPL-3.0-only

// The user's own PDFs. Everything here happens on this machine; `disclosures` lists what an
// identification would send, so that the person can agree to it or not.

import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256 } from "@keraia/kernel/core";
import type { Net } from "@keraia/kernel/net";
import { type CslItem, claimedWork, cslItem, findDoi, isTelling, sourceIdOf, wordsOf } from "@keraia/kernel/registry";
import type { RegistryName, Sha256, SourceId } from "@keraia/schema";
import { bibtexToCsl } from "./bib-csl.ts";
import { readBibliography } from "./bibliography.ts";
import { parseBibtex } from "./bibtex.ts";

export interface LibraryItem {
  path: string;
  sha256: Sha256;
  bytes: number;
  origin: "library:folder" | "library:zotero";
  /** What is known about the work so far. Nobody has checked it. */
  csl: CslItem;
  /** Where that comes from. `user`: an entry next to the file, an exported collection, or Zotero. */
  from: "user" | "file_name" | "text" | "nothing";
}
export interface LibraryProblem { path: string; code: "not_a_pdf" | "unreadable" | "invalid_json" | "invalid_entry" | "zotero_unavailable"; detail?: string }
export interface LibraryScan { items: LibraryItem[]; problems: LibraryProblem[] }

/** Reads a folder with its subfolders. Links are not followed and hidden folders are left out. */
export function scanFolder(dir: string): LibraryScan {
  const problems: LibraryProblem[] = [];
  const files = filesUnder(dir, problems).sort();
  const entries = new Map<string, CslItem>();
  for (const path of files.filter((path) => /\.(?:bib|json)$/i.test(path))) for (const [name, csl] of entriesFor(path, files, problems)) entries.set(name, csl);
  const items = new Map<Sha256, LibraryItem>();
  for (const path of files.filter((path) => /\.pdf$/i.test(path))) {
    const csl = entries.get(path) ?? entries.get(basename(path));
    const item = libraryItem(path, "library:folder", csl ? { csl, from: "user" } : fromName(basename(path)), problems);
    const known = item && items.get(item.sha256);
    if (item && (!known || (known.from === "nothing" && item.from !== "nothing"))) items.set(item.sha256, item);
  }
  return { items: [...items.values()], problems };
}

/** Not `readdirSync` with `recursive`: that one follows links to folders. */
function filesUnder(dir: string, problems: LibraryProblem[]): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter(({ name }) => !name.startsWith(".")).flatMap((entry) => (entry.isDirectory() ? filesUnder(join(dir, entry.name), problems) : entry.isFile() ? [join(dir, entry.name)] : []));
  } catch (error) {
    problems.push({ path: dir, code: "unreadable", detail: String((error as NodeJS.ErrnoException).code) });
    return [];
  }
}

function libraryItem(path: string, origin: LibraryItem["origin"], about: Pick<LibraryItem, "csl" | "from">, problems: LibraryProblem[]): LibraryItem | undefined {
  try {
    if (!startsAsPdf(path)) { problems.push({ path, code: "not_a_pdf" }); return undefined; }
    return { path, sha256: sha256(readFileSync(path)), bytes: statSync(path).size, origin, ...about };
  } catch (error) {
    problems.push({ path, code: "unreadable", detail: String((error as NodeJS.ErrnoException).code) });
    return undefined;
  }
}

function startsAsPdf(path: string): boolean {
  const file = openSync(path, "r");
  try {
    const head = Buffer.alloc(1024);
    return head.subarray(0, readSync(file, head)).includes("%PDF-");
  } finally {
    closeSync(file);
  }
}

/** What a `.bib` or `.json` says about files: the one with the same name, or those its `file` fields point at. */
function entriesFor(path: string, files: readonly string[], problems: LibraryProblem[]): [string, CslItem][] {
  const text = readFileSync(path, "utf8");
  const twin = files.find((file) => /\.pdf$/i.test(file) && file.replace(/\.pdf$/i, "") === path.replace(/\.(?:bib|json)$/i, ""));
  if (/\.json$/i.test(path)) {
    if (twin === undefined) return [];
    const { entries, problems: broken } = readBibliography({ path, content: text });
    problems.push(...broken.map(({ code, detail }): LibraryProblem => ({ path, code: code === "invalid_json" ? "invalid_json" : "invalid_entry", detail })));
    return entries.slice(0, 1).map(({ csl }) => [twin, csl]);
  }
  const { entries, problems: broken } = parseBibtex(text);
  problems.push(...broken.map(({ detail }): LibraryProblem => ({ path, code: "invalid_entry", detail })));
  if (twin !== undefined && entries[0]) return [[twin, bibtexToCsl(entries[0])]];
  // `description:path:type`, several of them separated by semicolons, or a plain path. Paths of
  // another machine are common, so the name of the file has to do.
  return entries.flatMap((entry) => (entry.fields.get("file") ?? "").replace(/\\(?=[_:;&%#\\])/g, "").split(";").flatMap((one): [string, CslItem][] => {
    const file = /([^:]*\.pdf)(?::|$)/i.exec(one)?.[1];
    return file === undefined ? [] : [[file.split(/[/\\]/).at(-1)!, bibtexToCsl(entry)]];
  }));
}

function fromName(name: string): Pick<LibraryItem, "csl" | "from"> {
  const stem = name.replace(/\.pdf$/i, "");
  const arxiv = /^(?:arxiv[-_ :.]?)?(\d{4}\.\d{4,5}(?:v\d+)?)$/i.exec(stem)?.[1];
  if (arxiv !== undefined) return { csl: preprint(arxiv), from: "file_name" };
  const doi = findDoi(/^10\.\d{4,9}[_%]/.test(stem) ? stem.replace(/^(10\.\d+)_/, "$1/") : "");
  return doi === undefined ? { csl: { type: "document" }, from: "nothing" } : { csl: { type: "document", DOI: doi }, from: "file_name" };
}

const preprint = (id: string): CslItem => ({ type: "article", archive: "arXiv", archive_location: id });

/** Lines that publishers print above a title. */
const ABOVE_TITLE = /^(?:published|accepted|under review|preprint|proceedings|journal|volume|vol\.|arxiv|https?:|doi|copyright|©|contents|available|research article|article|original)\b|\b(?:issn|isbn)\b/i;

/** Looks at the text of the first page, for files that nothing else is known about. What it finds is a guess, and D-SNAPSHOT-ID checks it later. */
export function withText(item: LibraryItem, firstPage: string): LibraryItem {
  if (item.from !== "nothing") return item;
  const stamp = /\barXiv:\s?((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})v\d+)\s*\[/.exec(firstPage)?.[1];
  if (stamp !== undefined) return { ...item, csl: preprint(stamp), from: "text" };
  const doi = findDoi(/(?:doi\.org\/|\bdoi:?\s*)(10\.\d{4,9}\/\S+)/i.exec(firstPage)?.[1] ?? "");
  if (doi !== undefined) return { ...item, csl: { type: "document", DOI: doi }, from: "text" };
  const title = firstPage.split("\n").map((line) => line.trim()).find((line) => wordsOf(line).length >= 3 && line.length <= 250 && !ABOVE_TITLE.test(line));
  return title === undefined ? item : { ...item, csl: { type: "document", title }, from: "text" };
}

export interface Disclosure { path: string; sends: string[]; to: RegistryName[] }
const REGISTRIES: RegistryName[] = ["doi.org", "crossref", "datacite", "openalex", "dblp", "arxiv"];

/** What identifying these files would tell the registries: identifiers, titles, first authors, journals. Never text of a file. */
export function disclosures(items: readonly LibraryItem[]): Disclosure[] {
  return items.map(({ path, csl }) => {
    const { dois, links, mentions, title, authors: [first], venue } = claimedWork(csl);
    const author = first && ("family" in first ? first.family : first.literal);
    // Surnames and journals are only ever asked about when there is a title to look for.
    return { path, sends: [...new Set([...dois, ...links.flat(), ...mentions]), ...(title === undefined ? [] : [title, author, venue].filter((text) => text !== undefined))], to: REGISTRIES };
  }).filter(({ sends }) => sends.length > 0);
}

/** The user's copy of a work: by DOI or arXiv ID, else by title and year, if the title is not one that many works have. */
export function findInLibrary(items: readonly LibraryItem[], { ids, title, year }: { ids: readonly SourceId[]; title?: string; year?: number }): LibraryItem | undefined {
  const words = wordsOf(title ?? "");
  const claims = items.map((item) => ({ item, claim: claimedWork(item.csl) }));
  return (claims.find(({ claim }) => claim.dois.some((doi) => ids.includes(sourceIdOf(doi))))
    ?? claims.find(({ claim }) => isTelling(words) && wordsOf(claim.title ?? "").join("") === words.join("") && year !== undefined && claim.year !== undefined && Math.abs(claim.year - year) <= 1))?.item;
}

const ZOTERO = "http://localhost:23119";

/**
 * The items of a running Zotero 7 that have a PDF, over its local API; the user has to allow it in
 * the settings of Zotero. `origin` comes from the configuration.
 */
export async function zoteroItems(net: Net, { origin = ZOTERO, collection }: { origin?: string; collection?: string } = {}): Promise<LibraryScan> {
  const problems: LibraryProblem[] = [];
  const base = `${origin}/api/users/0`;
  const get = async (url: string, accept: string): Promise<string | undefined> => {
    const outcome = await net.fetch(url, { store: "hash-only", accept, trustedOrigin: origin, maxBytes: 200 * 1024 * 1024, retries: 0 });
    if (outcome.outcome === "ok") return new TextDecoder().decode(outcome.bytes);
    problems.push({ path: url, code: "zotero_unavailable", detail: outcome.outcome === "undetermined" ? outcome.reason : outcome.outcome });
    return undefined;
  };
  const list = async (query: string): Promise<Record<string, unknown>[]> => {
    const url = `${base}${collection === undefined ? "" : `/collections/${encodeURIComponent(collection)}`}/items${query}`;
    const text = await get(url, "application/json");
    try {
      const value: unknown = JSON.parse(text ?? "[]");
      if (Array.isArray(value)) return value.map((one) => Object(one) as Record<string, unknown>);
    } catch {}
    problems.push({ path: url, code: "zotero_unavailable", detail: "another program answers at this address" });
    return [];
  };
  const works = new Map((await list("/top?format=json&include=csljson")).map((item) => [String(item["key"]), item["csljson"]]));
  if (problems.length > 0) return { items: [], problems };
  const items: LibraryItem[] = [];
  for (const attachment of await list("?format=json&itemType=attachment")) {
    const { parentItem, contentType } = Object(attachment["data"]) as Record<string, unknown>;
    const work = works.get(String(parentItem));
    if (contentType !== "application/pdf" || work === undefined) continue;
    const file = await get(`${base}/items/${encodeURIComponent(String(attachment["key"]))}/file/view/url`, "text/plain");
    if (file === undefined) continue;
    try {
      // Zotero sends the output of its exporter as a string that holds a list.
      const value: unknown = typeof work === "string" ? JSON.parse(work) : work;
      const item = libraryItem(fileURLToPath(file.trim()), "library:zotero", { csl: cslItem(Array.isArray(value) ? value[0] : value), from: "user" }, problems);
      if (item) items.push(item);
    } catch (error) {
      problems.push({ path: file, code: "invalid_entry", detail: (error as Error).message });
    }
  }
  return { items, problems };
}
