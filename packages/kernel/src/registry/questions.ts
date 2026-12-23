// SPDX-License-Identifier: AGPL-3.0-only

// Every question a deterministic check may put to a registry, and the one URL that asks it.
// A recorded answer counts only if its URL is exactly the URL of a question here, sent to the
// registry's own host. So nobody can pass a 404 for one DOI off as the absence of another, and
// a request that omits a parameter the check depends on is not an answer at all.

import type { RegistryName, RegistryResponse } from "@keraia/schema";

export type DoiRegistry = "crossref" | "datacite" | "openalex";
export type TitleRegistry = "crossref" | "openalex" | "dblp" | "arxiv";
export type SearchRegistry = "openalex" | "arxiv" | "dblp" | "crossref";

export type Question =
  /** Which agency registered each DOI, or that it does not exist. */
  | { ask: "agency"; dois: string[] }
  /** The DOI that another one stands for: a short one of shortdoi.org, or one from before a journal moved. */
  | { ask: "alias"; doi: string }
  /** The CSL-JSON of the agency, by content negotiation. */
  | { ask: "csl"; doi: string }
  | { ask: "dois"; registry: DoiRegistry; dois: string[] }
  /** One record of OpenAlex by its ID, with the authors. */
  | { ask: "openalex"; id: string }
  /** The journals that OpenAlex has under a name. */
  | { ask: "venue"; name: string }
  /** Works with these words in the title; all but arXiv also take a surname. */
  | { ask: "title"; registry: TitleRegistry; words: string; author?: string }
  /** One version of a preprint: its title may have been another one. */
  | { ask: "arxiv"; id: string; version: number }
  /** All versions of a preprint, its withdrawal and license (OAI-PMH). */
  | { ask: "arxiv-history"; id: string }
  /** A free search, for the search tool. It never decides a check. */
  | { ask: "search"; registry: SearchRegistry; query: string; limit: number; years?: [from: number, to: number] };

export interface Request { registry: RegistryName; url: string; accept: string }

/** DBLP lifts its daily limit for programs that say what they are. A constant, because it is a part of recorded URLs. */
const DBLP_APP = "keraia_0.1";
const ROWS = { crossref: 10, dblp: 100, arxiv: 50 };
const CROSSREF_FIELDS = "DOI,title,subtitle,original-title,author,editor,issued,published-print,published-online,container-title,short-container-title,event,type,relation,update-to,updated-by,ISBN";
const OPENALEX_FIELDS = "id,doi,ids,display_name,publication_year,type,is_retracted,is_pulled,pull_notice_works,indexed_in,primary_location";

const JSON_TYPE = "application/json";
const ATOM_TYPE = "application/atom+xml";
export const CSL_TYPE = "application/vnd.citationstyles.csl+json";

const encode = (text: string): string => encodeURIComponent(text).replaceAll("'", "%27");
const query = (params: Record<string, string | number>): string => Object.entries(params).map(([name, value]) => `${name}=${encode(String(value))}`).join("&");
/** Crossref and DataCite take several DOIs in one request, separated by commas. A DOI that contains one is asked alone. */
export const isAwkward = (doi: string): boolean => doi.includes(",");

export function requestFor(question: Question): Request {
  switch (question.ask) {
    case "agency": return { registry: "doi.org", url: `https://doi.org/doiRA/${question.dois.map(encode).join(",")}`, accept: JSON_TYPE };
    case "alias": return { registry: "doi.org", url: `https://doi.org/api/handles/${encode(question.doi)}?${query({ type: "HS_ALIAS" })}`, accept: JSON_TYPE };
    case "csl": return { registry: "doi.org", url: `https://doi.org/${encode(question.doi)}`, accept: CSL_TYPE };
    case "arxiv": return { registry: "arxiv", url: `https://export.arxiv.org/api/query?${query({ id_list: `${question.id}v${question.version}`, max_results: 1 })}`, accept: ATOM_TYPE };
    case "arxiv-history": return { registry: "arxiv", url: `https://oaipmh.arxiv.org/oai?${query({ verb: "GetRecord", identifier: `oai:arXiv.org:${question.id}`, metadataPrefix: "arXivRaw" })}`, accept: "text/xml" };
    case "openalex": return { registry: "openalex", url: `https://api.openalex.org/works/${encode(question.id)}?${query({ select: `${OPENALEX_FIELDS},authorships` })}`, accept: JSON_TYPE };
    case "venue": return { registry: "openalex", url: `https://api.openalex.org/autocomplete/sources?${query({ q: question.name })}`, accept: JSON_TYPE };
    case "dois": return { registry: question.registry, url: doisUrl(question.registry, question.dois), accept: JSON_TYPE };
    case "title": case "search": return { registry: question.registry, url: question.ask === "title" ? titleUrl(question) : searchUrl(question), accept: question.registry === "arxiv" ? ATOM_TYPE : JSON_TYPE };
  }
}

function doisUrl(registry: DoiRegistry, dois: string[]): string {
  const alone = dois.length === 1 && isAwkward(dois[0]!) ? encode(dois[0]!) : undefined;
  switch (registry) {
    case "crossref": return alone ? `https://api.crossref.org/works/${alone}` : `https://api.crossref.org/works?${query({ filter: dois.map((doi) => `doi:${doi}`).join(","), select: CROSSREF_FIELDS, rows: dois.length })}`;
    case "datacite": return alone ? `https://api.datacite.org/dois/${alone}` : `https://api.datacite.org/dois?${query({ ids: dois.join(","), "page%5Bsize%5D": dois.length })}`;
    // Always one: single records are free, and lists cost a part of the daily budget. OpenAlex keeps one
    // record for all forms of a work, and only the list of places shows the DOIs it stands for.
    case "openalex": return `https://api.openalex.org/works/doi:${encode(dois[0]!)}?${query({ select: `${OPENALEX_FIELDS},locations` })}`;
  }
}

function titleUrl({ registry, words, author }: Question & { ask: "title" }): string {
  switch (registry) {
    case "crossref": return `https://api.crossref.org/works?${query({ "query.title": words, ...(author !== undefined && { "query.author": author }), select: CROSSREF_FIELDS, rows: ROWS.crossref })}`;
    case "arxiv": return `https://export.arxiv.org/api/query?${query({ search_query: `ti:"${words}"`, max_results: ROWS.arxiv })}`;
    // OpenAlex sells searches, but gives away the one for people who are still typing. It wants the title as it is
    // written, and without the other parameters it leaves out retracted works and most of its records.
    case "openalex": return `https://api.openalex.org/autocomplete/works?${query({ q: words, ...(author !== undefined && { filter: `raw_author_name.search:${author}` }), corpus: "all", include_pulled: "true" })}`;
    // `$` asks DBLP for the whole word instead of a prefix.
    case "dblp": return `https://api.dblp.org/v1/search/publ/api?${query({ q: [...words.split(" ").map((word) => `${word}$`), ...(author === undefined ? [] : [author])].join(" "), format: "json", h: ROWS.dblp, app: DBLP_APP })}`;
  }
}

function searchUrl({ registry, query: text, limit, years }: Question & { ask: "search" }): string {
  const [from, to] = years ?? [];
  switch (registry) {
    case "openalex": return `https://api.openalex.org/works?${query({ search: text, ...(years && { filter: `publication_year:${from}-${to}` }), include_pulled: "true", select: `${OPENALEX_FIELDS},authorships`, "per-page": limit })}`;
    case "crossref": return `https://api.crossref.org/works?${query({ "query.bibliographic": text, ...(years && { filter: `from-pub-date:${from},until-pub-date:${to}` }), select: CROSSREF_FIELDS, rows: limit, sort: "relevance" })}`;
    case "arxiv": return `https://export.arxiv.org/api/query?${query({ search_query: `all:${text}${years ? ` AND submittedDate:[${from}01010000 TO ${to}12312359]` : ""}`, start: 0, max_results: limit, sortBy: "relevance" })}`;
    // DBLP filters by a single year only; the caller drops what is outside the range.
    case "dblp": return `https://api.dblp.org/v1/search/publ/api?${query({ q: text, format: "json", h: limit })}`;
  }
}

/** The question whose URL this is, or `undefined` for any other URL, even one that looks alike. */
export function questionOf({ registry, ...response }: RegistryResponse): Question | undefined {
  const record = response.fetch;
  const guess = URL.canParse(record.url) ? guessQuestion(registry, new URL(record.url)) : undefined;
  if (!guess) return undefined;
  const request = requestFor(guess);
  return request.registry === registry && new URL(request.url).href === record.url && request.accept === record.accept ? guess : undefined;
}

function guessQuestion(registry: RegistryName, url: URL): Question | undefined {
  const get = (name: string) => url.searchParams.get(name) ?? "";
  const path = (prefix: string) => decode(url.pathname.slice(prefix.length));
  const listed = (value: string, prefix = "") => value.split(",").map((doi) => doi.slice(prefix.length));
  switch (registry) {
    case "doi.org": return url.pathname.startsWith("/doiRA/") ? { ask: "agency", dois: url.pathname.slice(7).split(",").map(decode) } : get("type") !== "" ? { ask: "alias", doi: path("/api/handles/") } : { ask: "csl", doi: path("/") };
    case "arxiv": {
      if (get("verb") !== "") return { ask: "arxiv-history", id: get("identifier").slice("oai:arXiv.org:".length) };
      const [, id, version] = /^(.+)v(\d+)$/.exec(get("id_list")) ?? [];
      if (id !== undefined) return { ask: "arxiv", id, version: Number(version) };
      if (get("sortBy") === "") return { ask: "title", registry, words: get("search_query").slice('ti:"'.length, -1) };
      const [, text = "", from, to] = /^all:(.*?)(?: AND submittedDate:\[(\d{4})01010000 TO (\d{4})12312359\])?$/s.exec(get("search_query")) ?? [];
      return { ask: "search", registry, query: text, limit: Number(get("max_results")), ...range(from, to) };
    }
    case "crossref": {
      if (url.pathname !== "/works") return { ask: "dois", registry, dois: [path("/works/")] };
      if (get("filter").startsWith("doi:")) return { ask: "dois", registry, dois: listed(get("filter"), "doi:") };
      const [, from, to] = /^from-pub-date:(\d{4}),until-pub-date:(\d{4})$/.exec(get("filter")) ?? [];
      if (get("sort") !== "") return { ask: "search", registry, query: get("query.bibliographic"), limit: Number(get("rows")), ...range(from, to) };
      return { ask: "title", registry, ...withAuthor([get("query.title"), url.searchParams.get("query.author") ?? undefined]) };
    }
    case "datacite": return { ask: "dois", registry, dois: url.pathname === "/dois" ? listed(get("ids")) : [path("/dois/")] };
    case "openalex": {
      if (url.pathname === "/autocomplete/sources") return { ask: "venue", name: get("q") };
      if (url.pathname === "/autocomplete/works") return { ask: "title", registry, ...withAuthor([get("q"), get("filter").split(":")[1]]) };
      const name = path("/works/");
      if (name !== "") return name.startsWith("doi:") ? { ask: "dois", registry, dois: [name.slice(4)] } : { ask: "openalex", id: name };
      const [, from, to] = /^publication_year:(\d{4})-(\d{4})$/.exec(get("filter")) ?? [];
      return { ask: "search", registry, query: get("search"), limit: Number(get("per-page")), ...range(from, to) };
    }
    case "dblp": {
      const words = get("q").split(" ");
      if (get("app") === "") return { ask: "search", registry, query: get("q"), limit: Number(get("h")) };
      return { ask: "title", registry, ...withAuthor([words.filter((word) => word.endsWith("$")).map((word) => word.slice(0, -1)).join(" "), words.find((word) => !word.endsWith("$"))]) };
    }
    default: return undefined;
  }
}

const range = (from?: string, to?: string): { years?: [number, number] } => (from === undefined ? {} : { years: [Number(from), Number(to)] });
const withAuthor = ([words = "", author]: (string | undefined)[]) => ({ words, ...(author !== undefined && { author }) });

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
