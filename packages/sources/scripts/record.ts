// SPDX-License-Identifier: AGPL-3.0-only

// Records what the registries answer about a set of cases: every question that checking them asks for, whichever
// registries are down. Slow on purpose: one request at a time per registry, at the pace the registries ask for. What
// is recorded already is not asked again, <work-dir> caches the rest, and what no check asks for any more is dropped.
// Usage: node packages/sources/scripts/record.ts <cases.jsonl> <responses.jsonl> <work-dir>

import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BlobStore } from "@keraia/kernel/core";
import { createNet } from "@keraia/kernel/net";
import { type Question, requestFor } from "@keraia/kernel/registry";
import { RegistryClient } from "../src/index.ts";
import { OUTAGES, readCases, runCases } from "../test/support/corpus.ts";
import { type Recorded, keyOf, questionAt, readRecorded, unitsOf } from "../test/support/replay.ts";

const [casesPath, outPath, workDir] = process.argv.slice(2) as [string, string, string];
const cases = readCases(casesPath);
/** Without the failures: whoever did not answer last time is asked again. */
const recorded = new Map<string, Recorded>([...(existsSync(outPath) ? readRecorded(outPath) : [])].filter(([, one]) => !("status" in one)));

const real = createNet({ blobs: new BlobStore(join(workDir, "blobs")), cacheDir: join(workDir, "http") });
let requests = 0;
const client = new RegistryClient({
  net: {
    async fetch(url, request) {
      const question = questionAt(url)!;
      const units = unitsOf(question);
      const outcome = await real.fetch(url, request);
      if (!outcome.record.cached) requests++;
      if (outcome.outcome === "undetermined") {
        console.log(`  ${outcome.reason} ${outcome.record.status ?? ""} ${url.slice(0, 150)}`);
        for (const unit of units) recorded.set(keyOf(unit), { question: unit, status: outcome.record.status ?? 503 });
      } else for (const one of extract(question, units, new TextDecoder().decode(outcome.bytes), outcome.record.contentType ?? "")) recorded.set(keyOf(one.question), one);
      return outcome;
    },
  },
});

for (let size = -1; recorded.size > size;) {
  size = recorded.size;
  const asked = new Map<string, Question>();
  for (const down of OUTAGES) for (const question of (await runCases(cases, recorded, down)).asked) asked.set(keyOf(question), question);
  const open = [...asked].filter(([key]) => !recorded.has(key)).map(([, question]) => question);
  console.log(`${asked.size} questions, ${open.length} without an answer, ${requests} requests so far`);
  await client.ask(open);
  const kept = [...recorded.entries()].filter(([key]) => asked.has(key) || open.length > 0).sort(([a], [b]) => (a < b ? -1 : 1));
  // Some records have the address of an author in the place of a name.
  writeFileSync(outPath, `${kept.map(([, one]) => JSON.stringify(one)).join("\n")}\n`.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[address]"));
}

type Json = Record<string, any>;

/** The parts of an answer that the kernel reads, per question; the rest (abstracts, affiliations, reference lists, ORCID iDs) is not kept. */
function extract(question: Question, units: Question[], text: string, type: string): Recorded[] {
  const { registry } = requestFor(question);
  if (registry === "arxiv") return [{ question, type, body: text.replace(/<(summary|abstract|submitter)>[\s\S]*?<\/\1>/g, "") }];
  const body = JSON.parse(text) as Json;
  if (question.ask === "agency") return units.map((unit, i) => ({ question: unit, item: (body as unknown as Json[])[i] }));
  if (question.ask === "csl") return [{ question, type: "application/vnd.citationstyles.csl+json", body: crossref(body) }];
  if (question.ask === "alias") return [{ question, item: body["responseCode"] === 1 ? body : null }];
  if (question.ask === "openalex") return [{ question, item: body["id"] ? openalex(body) : null }];
  if (question.ask === "dois") {
    const items: Json[] = question.registry === "crossref" ? (body["message"].items ?? [body["message"]]).map(crossref) : question.registry === "datacite" ? [body["data"]].flat().map(datacite) : [body].map(openalex);
    const names = (item: Json): string => JSON.stringify([item["DOI"], item["attributes"]?.doi, item["doi"], item["ids"]?.arxiv?.replace("https://arxiv.org/abs/", "10.48550/arxiv."), ...(item["locations"] ?? []).map((place: Json) => place["landing_page_url"])]).toLowerCase();
    return question.dois.map((doi, i) => ({ question: units[i]!, item: items.find((item) => names(item).includes(`${doi}"`)) ?? null }));
  }
  const kept = registry === "crossref" ? { ...body, message: { "total-results": body["message"]["total-results"], items: body["message"].items.map(crossref) } }
    : registry === "openalex" ? { meta: { count: body["meta"].count }, results: body["results"].map((item: Json) => pick(item, "id", "external_id", "display_name")) }
    : { result: { hits: { "@total": body["result"].hits["@total"], ...(body["result"].hits.hit && { hit: body["result"].hits.hit.map(dblp) }) } } };
  return [{ question, type: "application/json", body: kept }];
}

function pick(from: Json, ...names: string[]): Json { return Object.fromEntries(names.filter((name) => from[name] !== undefined).map((name) => [name, from[name]])); }
function crossref(item: Json): Json {
  const people = (list?: Json[]) => list?.map((person) => pick(person, "given", "family", "name", "literal", "suffix"));
  return {
    ...pick(item, "DOI", "title", "subtitle", "original-title", "issued", "published-print", "published-online", "container-title", "short-container-title", "type", "ISBN", "update-to", "updated-by", "volume", "issue", "page", "publisher", "URL"),
    ...(item["author"] && { author: people(item["author"]) }), ...(item["editor"] && { editor: people(item["editor"]) }), ...(item["event"]?.name && { event: { name: item["event"].name } }), relation: pick(item["relation"] ?? {}, "is-preprint-of", "has-preprint"),
  };
}
function datacite(item: Json): Json {
  const record = item["attributes"];
  return { id: item["id"], attributes: { ...pick(record, "doi", "titles", "publicationYear", "dates", "version", "types", "container", "publisher"), creators: record.creators.map((one: Json) => pick(one, "name", "givenName", "familyName", "nameType")), relatedIdentifiers: (record.relatedIdentifiers ?? []).filter((one: Json) => one["relationType"] === "IsVersionOf") } };
}
function openalex(item: Json): Json {
  const place = item["primary_location"];
  return {
    ...pick(item, "id", "doi", "ids", "display_name", "publication_year", "type", "is_retracted", "is_pulled", "pull_notice_works", "indexed_in"),
    ...(place && { primary_location: { ...pick(place, "version", "raw_source_name"), source: place.source && pick(place.source, "display_name", "type") } }), ...(item["locations"] && { locations: item["locations"].map((place: Json) => pick(place, "landing_page_url")).filter((place: Json) => /10\.\d{4}/.test(place["landing_page_url"] ?? "")) }),
    ...(item["authorships"] && { authorships: item["authorships"].map((one: Json) => ({ author: pick(one["author"], "display_name") })) }),
  };
}
function dblp(hit: Json): Json {
  const authors = [hit["info"].authors?.author ?? []].flat().map((author: Json) => pick(author, "text"));
  return { info: { ...pick(hit["info"], "title", "venue", "volume", "year", "type", "key", "doi"), authors: { author: authors } } };
}
