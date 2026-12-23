// SPDX-License-Identifier: AGPL-3.0-only

import { type SearchRegistry, type WorkRecord, findArxivId, findDoi, personFromName, sourceIdOf } from "@keraia/kernel/registry";
import type { RegistryName, RegistryResponse, SearchTrace, SourceId } from "@keraia/schema";
import type { RegistryClient } from "./client.ts";
import { type Candidate, mergeRecords } from "./merge.ts";

export const SEMANTIC_SCHOLAR: RegistryName = "semantic_scholar";
/** In this order the results are interleaved; the order in which they were asked for does not matter. */
export const SEARCH_REGISTRIES: readonly RegistryName[] = ["openalex", "arxiv", "dblp", "crossref", SEMANTIC_SCHOLAR];

export interface SearchRequest {
  query: string;
  registries: readonly RegistryName[];
  yearFrom?: number;
  yearTo?: number;
  /** Results per registry, and candidates in all. */
  limit: number;
}

export interface SearchResult {
  candidates: Candidate[];
  /** What `search.performed` records besides the ID of the trace. */
  facts: Omit<SearchTrace, "id" | "handle" | "session" | "at">;
}

type Found = WorkRecord & { openAccessPdf?: string };

/** Asks the registries side by side. A registry that fails has no entry in `facts.results`; its response says why. */
export async function searchWorks(client: RegistryClient, { query, registries, yearFrom, yearTo, limit }: SearchRequest): Promise<SearchResult> {
  const known = SEARCH_REGISTRIES.filter((registry) => registries.includes(registry));
  const unknown = registries.filter((registry) => !known.includes(registry));
  if (known.length === 0 || unknown.length > 0) throw new RangeError(`cannot search in ${unknown.join(", ") || "no registry"}`);
  const years: { years?: [number, number] } = yearFrom === undefined && yearTo === undefined ? {} : { years: [yearFrom ?? 1000, yearTo ?? 2999] };
  const answers = await Promise.all(known.map(async (registry) => {
    if (registry === SEMANTIC_SCHOLAR) return { registry, ...(await searchSemanticScholar(client, query, limit, yearFrom, yearTo)) };
    const question = { ask: "search", registry: registry as SearchRegistry, query, limit, ...(registry === "dblp" ? {} : years) } as const;
    await client.ask([question]);
    const answer = client.answers.get(question);
    return { registry, response: answer?.response, total: answer?.total ?? 0, works: answer && answer.silence === undefined ? answer.works : undefined };
  }));
  const inRange = ({ years: [year] }: WorkRecord) => year === undefined || (year >= (yearFrom ?? -Infinity) && year <= (yearTo ?? Infinity));
  const lists = answers.map(({ works }) => (works ?? []).filter((work) => work.ids.length > 0 && inRange(work)));
  const interleaved = Array.from({ length: Math.max(0, ...lists.map((list) => list.length)) }, (_, rank) => lists.flatMap((list) => list.slice(rank, rank + 1))).flat();
  return {
    candidates: mergeRecords(interleaved).slice(0, limit),
    facts: {
      query, registries: known, filters: { ...(yearFrom !== undefined && { year_from: String(yearFrom) }), ...(yearTo !== undefined && { year_to: String(yearTo) }), limit: String(limit) },
      results: answers.flatMap(({ registry, works, total }, i) => (works ? [{ registry, count: total, ids: lists[i]!.map(({ ids }) => ids[0]!) }] : [])), responses: answers.flatMap(({ response }) => (response ? [response] : [])),
    },
  };
}

type Json = Record<string, unknown>;
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map((item) => Object(item) as Json) : []);

/**
 * Semantic Scholar forbids keeping its responses, so nothing here can be checked again: its
 * records are candidates and hints, and never evidence of a deterministic check.
 */
async function searchSemanticScholar(client: RegistryClient, query: string, limit: number, from?: number, to?: number): Promise<{ response: RegistryResponse; total: number; works: Found[] | undefined }> {
  const years = from === undefined && to === undefined ? "" : `&year=${from ?? ""}-${to ?? ""}`;
  const url = `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(query)}&limit=${limit}&fields=title,year,venue,authors,externalIds,openAccessPdf${years}`;
  const outcome = await client.fetch(SEMANTIC_SCHOLAR, url, { accept: "application/json", store: "hash-only", contentTypes: ["application/json"], retries: 1 });
  const response = { registry: SEMANTIC_SCHOLAR, fetch: outcome.record };
  if (outcome.outcome !== "ok") return { response, total: 0, works: undefined };
  let answer: Json;
  try {
    answer = Object(JSON.parse(new TextDecoder().decode(outcome.bytes))) as Json;
  } catch {
    return { response, total: 0, works: undefined };
  }
  const works = list(answer["data"]).map((paper): Found => {
    const external = Object(paper["externalIds"]) as Json;
    const [doi, arxiv, pdf] = [findDoi(text(external["DOI"])), findArxivId(`arXiv:${text(external["ArXiv"])}`), text((Object(paper["openAccessPdf"]) as Json)["url"])];
    const ids: SourceId[] = [...(doi ? [sourceIdOf(doi)] : []), ...(arxiv ? [`arxiv:${arxiv.id}` as const] : []), ...(/^[0-9a-f]{40}$/.test(text(paper["paperId"])) ? [`s2:${text(paper["paperId"])}` as const] : [])];
    return {
      registry: SEMANTIC_SCHOLAR, ids: [...new Set(ids)], kind: "other", titles: [text(paper["title"])].filter((title) => title !== ""), authors: list(paper["authors"]).map((author) => personFromName(text(author["name"]))),
      authorsComplete: true, editors: [], years: typeof paper["year"] === "number" ? [paper["year"]] : [], venues: [text(paper["venue"])].filter((venue) => venue !== ""), notices: [], published: [], preprints: [], ...(/^https:/.test(pdf) && { openAccessPdf: pdf }),
    };
  });
  return { response, total: typeof answer["total"] === "number" ? answer["total"] : works.length, works };
}
