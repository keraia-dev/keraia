// SPDX-License-Identifier: AGPL-3.0-only

import type { CheckReason, FetchReason, RegistryResponse } from "@keraia/schema";
import { XmlError, parseXml, sha256, xmlChildren, xmlText } from "../core/index.ts";
import { type DoiRegistry, type Question, questionOf } from "./questions.ts";
import { type Json, array, arxivHistory, arxivWork, crossrefWork, dataciteWork, dblpWork, object, openalexWork } from "./records.ts";
import { formsOfTitle, wordsOf } from "./text.ts";
import { type CslItem, type WorkRecord, cslItem, findDoi, sourceIdOf } from "./work.ts";

/**
 * A recorded response, read as the answer to the question in its URL. Either the registry said
 * something in the form it is known to use (`works` may be empty: that is its "no"), or it was
 * silent for the reason given. There is nothing in between: an error page, a changed format or a
 * body that does not match its hash is silence.
 */
export interface Answer {
  question: Question;
  response: RegistryResponse;
  silence?: CheckReason;
  works: WorkRecord[];
  /** What the registry says it found, and whether all of it is here. Only a complete answer can say "no". */
  total: number;
  complete: boolean;
  /** Agency of each DOI asked, `null` if the DOI does not exist. */
  agencies: Map<string, string | null>;
  /** The DOI that another one stands for, or the names of journals. */
  names: string[];
  csl?: CslItem;
}

type Content = Partial<Pick<Answer, "works" | "total" | "complete" | "agencies" | "names" | "csl">>;

/** The body is not what this registry sends. */
class Unreadable extends Error {}

const SILENCE: Partial<Record<FetchReason, CheckReason>> = { offline: "offline", timeout: "timeout", aborted: "timeout" };
/** Some agencies describe their DOIs to nobody, or only without TLS. Then doi.org hands on to a page that `net` does not take. */
const HAS_NO_CSL: ReadonlySet<FetchReason> = new Set(["blocked_url", "content_type"]);

/** `undefined` if the response does not answer any question of the kernel. */
export function readAnswer(response: RegistryResponse, body: Uint8Array | undefined): Answer | undefined {
  const question = questionOf(response);
  if (!question) return undefined;
  const record = response.fetch;
  const base = { question, response, works: [], total: 0, complete: false, agencies: new Map<string, string | null>(), names: [] };
  if (record.outcome === "undetermined") return { ...base, silence: question.ask === "csl" && HAS_NO_CSL.has(record.reason) ? "no_independent_record" : SILENCE[record.reason] ?? "registry_unavailable" };
  if (!body || sha256(body) !== record.sha256) return { ...base, silence: "text_unavailable" };
  // Only doi.org hands on to other hosts by design, and what they send has to name the DOI. A "no" is always the word of the host that was asked.
  const isElsewhere = record.redirects.some(({ url }) => new URL(url).host !== new URL(record.url).host);
  if (isElsewhere && !(question.ask === "csl" && record.outcome === "ok")) return { ...base, silence: "registry_unavailable" };
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    if (record.outcome === "ok") return { ...base, ...readBody(question, text) };
    if (!saysNo(question, text)) return { ...base, silence: "registry_unavailable" };
    return { ...base, complete: true, ...(question.ask === "csl" && { agencies: new Map([[question.doi, null]]) }) };
  } catch (error) {
    if (error instanceof Unreadable || error instanceof SyntaxError || error instanceof TypeError || error instanceof XmlError) return { ...base, silence: "registry_unavailable" };
    throw error;
  }
}

/** How each registry words a 404 of its own. A proxy or a moved API words it differently. */
function saysNo(question: Question, text: string): boolean {
  if (question.ask === "csl") return /<html/i.test(text);
  if (question.ask === "alias") return json(text)["responseCode"] === 100;
  if (question.ask === "openalex") return json(text)["error"] === "Not Found";
  if (question.ask !== "dois") return false;
  switch (question.registry) {
    case "crossref": return text.trim() === "Resource not found.";
    case "datacite": return array(json(text)["errors"]).some((error) => String(object(error)["status"]) === "404");
    case "openalex": return json(text)["error"] === "Not Found";
  }
}

const json = (text: string): Json => object(JSON.parse(text));

function count(value: unknown): number {
  const number = typeof value === "string" && value !== "" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isInteger(number) || number < 0) throw new Unreadable("a count is missing");
  return number;
}

function list(value: unknown): Json[] {
  if (!Array.isArray(value)) throw new Unreadable("a list is missing");
  return value.map(object);
}

function readBody(question: Question, text: string): Content {
  switch (question.ask) {
    case "agency": return { agencies: readAgencies(question.dois, JSON.parse(text)), complete: true };
    case "csl": {
      const raw = json(text);
      const csl = cslItem(raw);
      const doi = findDoi(csl.DOI ?? "");
      if (doi !== question.doi || csl.title === undefined) throw new Unreadable("CSL-JSON of another work, or without a title");
      return { csl: { ...csl, title: formsOfTitle(csl.title)[0]! }, works: [{ ...crossrefWork({ ...raw, relation: {}, "updated-by": [] }), registry: "doi.org", ids: [sourceIdOf(doi)] }], total: 1, complete: true };
    }
    case "alias": {
      const { handle, values } = json(text);
      if (String(handle).toLowerCase() !== question.doi) throw new Unreadable("another DOI");
      return { names: list(values).filter(({ type }) => type === "HS_ALIAS").map(({ data }) => findDoi(String(object(data)["value"]))).filter((doi) => doi !== undefined), complete: true };
    }
    case "venue": return { names: list(json(text)["results"]).map(({ display_name }) => String(display_name)), complete: true };
    case "dois": return onlyAsked(question.dois, readList(question.registry, text));
    case "openalex": return readList("openalex", text);
    case "title": {
      if (question.registry === "dblp") return readDblp(text);
      if (question.registry === "arxiv") return readAtom(text);
      const content = readList(question.registry, text);
      // Crossref ranks by likeness and never runs out of hits. Once titles lack words of the question, the ones
      // that have them all are through; ten hits with all the words can hide an eleventh.
      const words = question.words.split(" ");
      const isPast = question.registry === "crossref" && content.works!.some(({ titles }) => { const known = new Set(titles.flatMap(wordsOf)); return words.some((word) => !known.has(word)); });
      return { ...content, complete: content.complete || isPast };
    }
    case "arxiv": return readAtom(text);
    case "arxiv-history": return readOai(text);
    case "search": return question.registry === "dblp" ? readDblp(text) : question.registry === "arxiv" ? readAtom(text) : readList(question.registry, text);
  }
}

function readAgencies(asked: string[], value: unknown): Answer["agencies"] {
  const said = new Map(list(value).map((entry) => [findDoi(String(entry["DOI"])), typeof entry["RA"] === "string" ? entry["RA"] : /not exist|invalid/i.test(String(entry["status"])) ? null : undefined]));
  const agencies = asked.map((doi): [string, string | null | undefined] => [doi, said.get(doi)]).filter((entry): entry is [string, string | null] => entry[1] !== undefined);
  if (agencies.length === 0) throw new Unreadable("no DOI that was asked");
  return new Map(agencies);
}

/** Crossref, DataCite and OpenAlex answer with one record or a list of them. */
function readList(registry: DoiRegistry, text: string): Content {
  const root = json(text);
  switch (registry) {
    case "crossref": {
      const message = object(root["message"]);
      if (root["status"] !== "ok") throw new Unreadable("not a Crossref answer");
      if (root["message-type"] === "work") return one(crossrefWork(message));
      const works = list(message["items"]).map(crossrefWork);
      const total = count(message["total-results"]);
      return { works, total, complete: total <= works.length };
    }
    case "datacite": {
      if (!Array.isArray(root["data"])) { if (!root["data"]) throw new Unreadable("not a DataCite answer"); return one(dataciteWork(object(root["data"]))); }
      const works = list(root["data"]).map(dataciteWork);
      const total = count(object(root["meta"])["total"]);
      return { works, total, complete: total <= works.length };
    }
    case "openalex": {
      if (typeof root["id"] === "string") return one(openalexWork(root));
      const works = list(root["results"]).map(openalexWork);
      const total = count(object(root["meta"])["count"]);
      return { works, total, complete: total <= works.length };
    }
  }
}

const one = (work: WorkRecord): Content => ({ works: [work], total: 1, complete: true });

/** A record of a DOI that nobody asked for means that the question was not understood. */
function onlyAsked(dois: string[], content: Content): Content {
  const asked = new Set(dois.map(sourceIdOf));
  const works = content.works!.filter(({ ids, covers = [] }) => [...ids, ...covers].some((id) => asked.has(id)));
  return { ...content, works, complete: content.complete === true && works.length === content.works!.length };
}

function readDblp(text: string): Content {
  const hits = object(object(json(text)["result"])["hits"]);
  const works = array(hits["hit"]).map(object).map(dblpWork);
  const total = count(hits["@total"]);
  return { works, total, complete: total <= works.length };
}

function readAtom(text: string): Content {
  const feed = parseXml(text);
  const total = xmlChildren(feed, "opensearch:totalResults")[0];
  if (feed.name !== "feed" || !total) throw new Unreadable("not an arXiv feed");
  const works = xmlChildren(feed, "entry").map(arxivWork).filter((work) => work !== undefined);
  const found = count(xmlText(total).trim());
  return { works, total: found, complete: found <= works.length };
}

function readOai(text: string): Content {
  const root = parseXml(text);
  const [error] = xmlChildren(root, "error");
  if (error?.attributes.get("code") === "idDoesNotExist") return { works: [], total: 0, complete: true };
  const raw = xmlChildren(root, "GetRecord").flatMap((get) => xmlChildren(get, "record")).flatMap((record) => xmlChildren(record, "metadata")).flatMap((metadata) => xmlChildren(metadata, "arXivRaw"))[0];
  if (!raw) throw new Unreadable("not an arXiv record");
  return one(arxivHistory(raw));
}
