// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FetchReason, RegistryResponse } from "@keraia/schema";
import { sha256 } from "../../src/core/index.ts";
import { type Answer, Answers, type Question, readAnswer, requestFor } from "../../src/registry/index.ts";

export const sample = (name: string): Uint8Array => new Uint8Array(readFileSync(join(import.meta.dirname, "../registry/samples", name)));
const AT = "2026-12-23T06:30:00.000Z";

/** Every body the helpers here made up, by hash: what a blob store would keep. */
export const bodies = new Map<string, Uint8Array>();
export const reread = (response: RegistryResponse): Answer => readAnswer(response, response.fetch.outcome === "undetermined" ? undefined : bodies.get(response.fetch.sha256))!;

export interface Told { status?: number; type?: string; redirects?: { status: number; url: string }[]; at?: string }

/** The record `net.fetch` makes when the server of a question answers with this body. */
export function told(question: Question, body: Uint8Array | string | object, { status = 200, type = "application/json", redirects = [], at = AT }: Told = {}): { response: RegistryResponse; body: Uint8Array } {
  const bytes = body instanceof Uint8Array ? body : new TextEncoder().encode(typeof body === "string" ? body : JSON.stringify(body));
  bodies.set(sha256(bytes), bytes);
  const { registry, url, accept } = requestFor(question);
  const outcome = status === 404 || status === 410 ? "not_found" : "ok";
  return { response: { registry, fetch: { method: "GET", url: new URL(url).href, accept, at, redirects, cached: false, outcome, status, contentType: type, sha256: sha256(bytes), bytes: bytes.length, body: { sha256: sha256(bytes), class: "public" } } }, body: bytes };
}

export function silent(question: Question, reason: FetchReason = "connection", at = AT): Answer {
  const { registry, url, accept } = requestFor(question);
  return readAnswer({ registry, fetch: { method: "GET", url: new URL(url).href, accept, at, redirects: [], cached: false, outcome: "undetermined", reason } }, undefined)!;
}

export function answer(question: Question, body: Uint8Array | string | object, options?: Told): Answer {
  const { response, body: bytes } = told(question, body, options);
  const read = readAnswer(response, bytes);
  if (!read) throw new Error(`the kernel does not recognise its own question: ${response.fetch.url}`);
  return read;
}

export const answers = (...all: Answer[]): Answers => new Answers(all);

// ---- a small world of registries: works are declared once, every question is answered from them ----

export interface FakeWork {
  title: string;
  authors: string[];
  editors?: string[];
  /** The title as Crossref and OpenAlex have it, if they have it in another form. */
  filed?: { crossref: string; openalex: string };
  year: number;
  venue?: string;
  doi?: string;
  /** Names that doi.org knows for the DOI: `10/gfgzf7` of shortdoi.org, or the DOI that the work had at another publisher. */
  aliases?: string[];
  /** Who registered the DOI, if not Crossref: then Crossref does not know it. */
  agency?: string;
  arxiv?: string;
  dblp?: string;
  type?: string;
  /** Crossref `updated-by` types. */
  notices?: string[];
  /** DOIs of preprints that the publisher names. */
  preprints?: string[];
  openalex?: { retracted?: boolean; pulled?: boolean; published?: boolean; unknown?: boolean; type?: string };
  withdrawn?: boolean;
  publishedDoi?: string;
  /** Titles of earlier versions of a preprint. */
  earlier?: string[];
  /** Authors of its first version. */
  firstAuthors?: string[];
  latest?: number;
}

const DBLP_TYPES: Record<string, string> = { book: "Books and Theses", "journal-article": "Journal Articles", "proceedings-article": "Conference and Workshop Papers", preprint: "Informal and Other Publications" };
const split = (name: string) => { const at = name.lastIndexOf(" "); return { given: name.slice(0, at), family: name.slice(at + 1) }; };

const atom = (works: FakeWork[], version = 1) => `<feed><opensearch:totalResults>${works.length}</opensearch:totalResults>${works.slice(0, 50).map((work) => `<entry><id>http://arxiv.org/abs/${work.arxiv}v${version}</id><title>${work.title}</title><published>${work.year}-01-01</published>${work.publishedDoi ? `<arxiv:doi>${work.publishedDoi}</arxiv:doi>` : ""}${work.authors.map((name) => `<author><name>${name}</name></author>`).join("")}</entry>`).join("")}</feed>`;

/** Answers the kernel's questions the way the real registries do. `down` lists the registries that do not answer. */
export class FakeRegistries {
  readonly works: FakeWork[];
  readonly down = new Set<string>();
  readonly asked: Question[] = [];
  /** Journals that OpenAlex has never heard of. */
  readonly obscure = new Set<string>();
  constructor(...works: FakeWork[]) { this.works = works; }

  answer(question: Question): Answer {
    this.asked.push(question);
    const { registry } = requestFor(question);
    if (this.down.has(registry)) return silent(question);
    switch (question.ask) {
      case "agency": return answer(question, question.dois.map((doi) => { const work = this.#byDoi(doi) ?? this.works.find(({ aliases = [] }) => aliases.includes(doi)); return work ? { DOI: doi, RA: work.agency ?? (work.arxiv && doi.includes(work.arxiv) ? "DataCite" : "Crossref") } : { DOI: doi, status: "DOI does not exist" }; }));
      case "dois": return this.#list(question, question.dois.map((doi) => this.#byDoi(doi, question.registry)).filter((work) => work !== undefined));
      case "title": return this.#list(question, this.works.filter((work) => this.#knows(question.registry, work) && this.#hasWords(work, question)));
      case "alias": {
        const work = this.works.find(({ aliases = [] }) => aliases.includes(question.doi));
        return answer(question, work ? { responseCode: 1, handle: question.doi, values: [{ index: 1, type: "HS_ALIAS", data: { format: "string", value: work.doi!.toUpperCase() } }] } : { responseCode: 100, handle: question.doi }, { status: work ? 200 : 404 });
      }
      case "venue": return answer(question, { meta: { count: 2 }, results: [...(this.obscure.has(question.name) ? [] : [question.name]), `Bulletin of ${question.name}`].map((display_name) => ({ display_name, entity_type: "source" })) });
      case "openalex": return answer(question, this.#openalex(this.works[Number(question.id.slice(1)) - 1]!, true));
      case "arxiv": {
        const work = this.works.find((one) => one.arxiv === question.id);
        return answer(question, atom(work ? [{ ...work, title: work.earlier?.[question.version - 1] ?? work.title, authors: (question.version === 1 ? work.firstAuthors : undefined) ?? work.authors }] : [], question.version));
      }
      case "arxiv-history": {
        const work = this.works.find((one) => one.arxiv === question.id);
        return answer(question, work ? `<OAI-PMH><GetRecord><record><metadata><arXivRaw><id>${work.arxiv}</id><version version="v1"><date>1 Jan ${work.year}</date><size>${work.withdrawn ? 0 : 9}kb</size></version><title>${work.title}</title><authors>${work.authors.join(", ")}</authors></arXivRaw></metadata></record></GetRecord></OAI-PMH>` : `<OAI-PMH><error code="idDoesNotExist"/></OAI-PMH>`);
      }
      case "csl": {
        const work = this.#byDoi(question.doi);
        return work ? answer(question, { type: "article-journal", DOI: question.doi, title: work.filed?.crossref ?? work.title, author: work.authors.map(split), issued: { "date-parts": [[work.year]] }, ...(work.venue && { "container-title": work.venue }) }, { type: "application/vnd.citationstyles.csl+json" }) : silent(question);
      }
      default: throw new Error(`the world does not answer ${question.ask}`);
    }
  }

  #byDoi(doi: string, registry?: string): FakeWork | undefined {
    const of = (work: FakeWork) => [registry === "datacite" || (registry === "crossref" && work.agency) ? undefined : work.doi, registry === "crossref" || !work.arxiv ? undefined : `10.48550/arxiv.${work.arxiv}`];
    const found = this.works.find((work) => of(work).includes(doi));
    return registry === "openalex" && found?.openalex?.unknown ? undefined : found;
  }

  #knows(registry: string, work: FakeWork): boolean {
    return registry === "dblp" ? work.dblp !== undefined : registry === "crossref" ? work.doi !== undefined && !work.agency : registry === "arxiv" ? work.arxiv !== undefined : !work.openalex?.unknown;
  }

  #hasWords(work: FakeWork, { registry, words, author }: Question & { ask: "title" }): boolean {
    // For OpenAlex `0.3` and `shouldn't` are one word.
    const wordsIn = (text: string): string[] => text.toLowerCase().match(registry === "openalex" ? /[\p{L}\p{N}]+(?:[.'][\p{L}\p{N}]+)*/gu : /[\p{L}\p{N}]+/gu) ?? [];
    const [title, asked] = [wordsIn(work.title), wordsIn(words)];
    if (author !== undefined && !work.authors.join(" ").toLowerCase().replaceAll("'", registry === "dblp" ? "" : "'").includes(author)) return false;
    // Crossref ranks by likeness and DBLP wants every word; OpenAlex and arXiv want them in their order, too.
    if (registry === "crossref") return asked.filter((word) => title.includes(word)).length >= asked.length / 2;
    if (registry === "dblp") return asked.every((word) => title.includes(word));
    return ` ${title.join(" ")} `.includes(` ${asked.join(" ")} `);
  }

  #openalex(work: FakeWork, withAuthors = false) {
    return {
      id: `https://openalex.org/W${this.works.indexOf(work) + 1}`, doi: work.doi || work.arxiv ? `https://doi.org/${work.doi ?? `10.48550/arxiv.${work.arxiv}`}` : null, ids: work.arxiv ? { arxiv: `https://arxiv.org/abs/${work.arxiv}` } : {}, display_name: work.filed?.openalex ?? work.title, publication_year: work.year, type: work.openalex?.type ?? (work.type === "book" ? "book" : work.arxiv && !work.doi ? "preprint" : "article"),
      is_retracted: work.openalex?.retracted ?? false, is_pulled: work.openalex?.pulled ?? work.openalex?.retracted ?? false, primary_location: { version: work.openalex?.published ? "publishedVersion" : "submittedVersion", source: work.venue ? { display_name: work.venue } : null }, ...(withAuthors && { authorships: work.authors.map((name) => ({ author: { display_name: name } })) }),
    };
  }

  #list(question: Extract<Question, { ask: "dois" | "title" }>, works: FakeWork[]): Answer {
    switch (question.registry) {
      case "arxiv": return answer(question, atom(works));
      case "crossref": return answer(question, { status: "ok", "message-type": "work-list", message: { "total-results": works.length, items: works.map((work) => ({ DOI: work.doi, type: work.type ?? "journal-article", title: [work.filed?.crossref ?? work.title], author: work.authors.map(split), editor: (work.editors ?? []).map(split), issued: { "date-parts": [[work.year]] }, "container-title": work.venue ? [work.venue] : [], relation: { ...(work.publishedDoi && { "is-preprint-of": [{ "id-type": "doi", id: work.publishedDoi }] }), ...(work.preprints && { "has-preprint": work.preprints.map((id) => ({ "id-type": "doi", id })) }) }, "updated-by": (work.notices ?? []).map((type) => ({ type, DOI: "10.1000/notice", updated: { "date-time": "2020-01-01T00:00:00Z" } })) })) } });
      case "datacite": return answer(question, { meta: { total: works.length }, data: works.map((work) => ({ attributes: { doi: `10.48550/arxiv.${work.arxiv}`, titles: [{ title: work.title }], creators: work.authors.map((name) => ({ givenName: split(name).given, familyName: split(name).family })), publicationYear: work.year, version: String(work.latest ?? 1), types: { resourceTypeGeneral: "Preprint" }, dates: work.withdrawn ? [{ dateType: "Withdrawn", date: "2026-01-01", dateInformation: "v2" }] : [], relatedIdentifiers: work.publishedDoi ? [{ relationType: "IsVersionOf", relatedIdentifierType: "DOI", relatedIdentifier: work.publishedDoi }] : [] } })) });
      // The free search names works, and only their own records tell more.
      case "openalex": return question.ask === "title" ? answer(question, { meta: { count: works.length }, results: works.slice(0, 10).map((work) => { const { id, doi, display_name } = this.#openalex(work); return { id, external_id: doi, display_name }; }) })
        : works[0] ? answer(question, this.#openalex(works[0])) : answer(question, { error: "Not Found" }, { status: 404 });
      // DBLP sends at most a hundred hits.
      case "dblp": return answer(question, { result: { hits: { "@total": String(works.length), ...(works.length > 0 && { hit: works.slice(0, 100).map((work) => ({ info: { title: `${work.title}.`, authors: { author: work.authors.map((text) => ({ text })) }, year: String(work.year), venue: work.venue, type: DBLP_TYPES[work.type ?? (work.doi ? "journal-article" : work.venue === "CoRR" ? "preprint" : "proceedings-article")], key: work.dblp, ...(work.doi && { doi: work.doi }), ...(work.arxiv && { volume: `abs/${work.arxiv}` }) } })) }) } } });
    }
  }
}

/** Runs a derivation to its end, answering every question it leaves open. */
export function settle<T extends { open: Question[] }>(derive: (known: Answers) => T, world: Pick<FakeRegistries, "answer">, known = new Answers()): T {
  for (let round = 0; round < 12; round++) {
    const result = derive(known);
    if (result.open.length === 0) return result;
    for (const question of result.open) known.add(world.answer(question));
  }
  throw new Error("the derivation never stops asking");
}
