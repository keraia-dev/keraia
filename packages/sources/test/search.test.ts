// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { WorkRecord } from "@keraia/kernel/registry";
import { SearchTrace, assertValid } from "@keraia/schema";
import { RegistryClient, mergeRecords, searchWorks } from "../src/index.ts";
import { FakeWeb } from "./support/net.ts";

const record = (registry: string, ids: WorkRecord["ids"], title: string, authors: string[], year: number, more: Partial<WorkRecord> = {}): WorkRecord => ({
  registry, ids, kind: "article", titles: [title], authors: authors.map((family) => ({ family })), authorsComplete: true, editors: [], years: [year], venues: [], notices: [], published: [], preprints: [], ...more,
});

describe("merging candidates", () => {
  test("by DOI, by arXiv ID, and by title, year and first author", () => {
    const merged = mergeRecords([
      record("openalex", ["doi:10.1000/a", "openalex:W1"], "On Merging Records", ["Doe"], 2020), record("dblp", ["dblp:conf/x/1"], "On Merging Records.", ["Doe"], 2021), record("arxiv", ["arxiv:2001.00001"], "Another Work", ["Roe"], 2020),
      record("crossref", ["doi:10.1000/a"], "On merging records", ["Doe"], 2020), record("semantic_scholar", ["arxiv:2001.00001", "s2:x"] as unknown as WorkRecord["ids"], "Another work (preprint)", ["Roe"], 2020),
    ]);
    assert.deepEqual(merged.map(({ id, aliases, foundBy }) => [id, aliases, foundBy.map(({ registry }) => registry)]), [
      ["doi:10.1000/a", ["doi:10.1000/a", "dblp:conf/x/1", "openalex:W1"], ["openalex", "dblp", "crossref"]], ["arxiv:2001.00001", ["arxiv:2001.00001", "s2:x"], ["arxiv", "semantic_scholar"]],
    ]);
  });

  test("a record with both identifiers joins the works that were found under one of them", () => {
    const merged = mergeRecords([record("openalex", ["doi:10.1000/a"], "The Published Title", ["Doe"], 2021), record("dblp", ["dblp:x/1"], "Between", ["Zoe"], 2000), record("arxiv", ["arxiv:2001.00001"], "The First Title", ["Doe"], 2019), record("semantic_scholar", ["doi:10.1000/a", "arxiv:2001.00001"], "Any", [], 2021), record("crossref", ["arxiv:2001.00001"], "Any", [], 2019)]);
    assert.deepEqual(merged.map(({ id, foundBy }) => [id, foundBy.length]), [["doi:10.1000/a", 4], ["dblp:x/1", 1]]);
  });

  test("a common title is not enough", () => {
    assert.equal(mergeRecords([record("dblp", ["dblp:a/1"], "Editorial Notes", [], 2020), record("dblp", ["dblp:b/2"], "Editorial Notes", [], 2020)]).length, 2, "nobody signed them");
    assert.equal(mergeRecords([record("crossref", ["doi:10.1000/a"], "List of Reviewers", [], 2020), record("crossref", ["doi:10.1000/b"], "List of Reviewers", [], 2020)]).length, 2, "every journal has one");
    assert.equal(mergeRecords([record("dblp", ["dblp:a/1"], "Introduction", ["Doe"], 2020), record("dblp", ["dblp:b/2"], "Introduction", ["Roe"], 2020), record("dblp", ["dblp:c/3"], "Introduction", ["Doe"], 2010)]).length, 3);
  });

  test("two editorials of one editor are two works, whatever lies between them", () => {
    const merged = mergeRecords([record("crossref", ["doi:10.1000/e1"], "Editorial", ["Doe"], 2020), record("crossref", ["doi:10.1000/e2"], "Editorial", ["Doe"], 2021)]);
    assert.deepEqual(merged.map(({ id }) => id), ["doi:10.1000/e1", "doi:10.1000/e2"]);
  });

  test("the published DOI names the work, and a retraction is seen at once", () => {
    const [work] = mergeRecords([record("arxiv", ["arxiv:2001.00001"], "Title of the Work", ["Doe"], 2020, { published: ["doi:10.1000/b"], preprints: ["arxiv:2001.00001"] }), record("openalex", ["doi:10.1000/b", "openalex:W2"], "Title of the Work", ["Doe"], 2020, { notices: [{ effect: "retracted", type: "is_retracted" }] })]);
    assert.deepEqual([work!.id, work!.warnings], ["doi:10.1000/b", ["retracted"]]);
  });
});

describe("search", () => {
  const openalex = { meta: { count: 1234 }, results: [{ id: "https://openalex.org/W1", doi: "https://doi.org/10.1000/a", display_name: "Dense Retrieval", publication_year: 2020, type: "article", authorships: [{ author: { display_name: "Ann Doe" } }], primary_location: { source: { display_name: "Nature" }, version: "publishedVersion" } }, { id: "https://openalex.org/W2", display_name: "Sparse Retrieval", publication_year: 2019, type: "article", authorships: [] }] };
  const dblp = { result: { hits: { "@total": "2", hit: [{ info: { title: "Hybrid Retrieval.", year: "2021", key: "conf/a/1", venue: "SIGIR", authors: { author: { text: "Bob Roe" } } } }, { info: { title: "Ancient Retrieval.", year: "1975", key: "conf/a/2", venue: "SIGIR", authors: { author: { text: "Bob Roe" } } } }] } } };
  const web = () => new FakeWeb((url) => (url.includes("openalex") ? { body: JSON.stringify(openalex) } : url.includes("dblp") ? { body: JSON.stringify(dblp) } : undefined));

  test("interleaves the registries by their own rank and records what each one said", async () => {
    const fake = web();
    const { candidates, facts } = await searchWorks(new RegistryClient({ net: fake.net, now: fake.now, sleep: fake.sleep }), { query: "retrieval", registries: ["openalex", "dblp", "arxiv"], yearFrom: 2000, limit: 10 });
    assert.deepEqual(candidates.map(({ title, year, venue }) => [title, year, venue]), [["Dense Retrieval", 2020, "Nature"], ["Hybrid Retrieval", 2021, "SIGIR"], ["Sparse Retrieval", 2019, undefined]]);
    assert.deepEqual(facts.results, [{ registry: "openalex", count: 1234, ids: ["doi:10.1000/a", "openalex:W2"] }, { registry: "dblp", count: 2, ids: ["dblp:conf/a/1"] }]);
    assert.deepEqual([facts.filters, facts.registries, facts.responses.map(({ registry, fetch }) => [registry, fetch.outcome])], [{ year_from: "2000", limit: "10" }, ["openalex", "arxiv", "dblp"], [["openalex", "ok"], ["arxiv", "undetermined"], ["dblp", "ok"]]]);
    assertValid(SearchTrace, { id: "01JE0000000000000000000001", handle: "q:abcde", session: "01JE0000000000000000000002", at: "2026-12-23T00:00:00.000Z", ...facts }, "trace");
  });

  test("a year that bounds the search on one side goes to every registry that can take it", async () => {
    const asked = async (years: { yearFrom?: number; yearTo?: number }) => { const fake = web(); await searchWorks(new RegistryClient({ net: fake.net, now: fake.now, sleep: fake.sleep }), { query: "retrieval", registries: ["openalex", "arxiv", "semantic_scholar"], limit: 5, ...years }); return fake.requests.map(({ url }) => decodeURIComponent(url)); };
    for (const [years, patterns] of [[{ yearFrom: 2000 }, [/publication_year:2000-2999/, /submittedDate:\[2000/, /&year=2000-$/]], [{ yearTo: 1999 }, [/publication_year:1000-1999/, /submittedDate:\[1000\d+[+ ]TO[+ ]1999/, /&year=-1999$/]]] as const) {
      const urls = await asked(years);
      for (const pattern of patterns) assert.ok(urls.some((url) => pattern.test(url)), `${pattern} in ${urls.join("\n")}`);
    }
    assert.ok((await asked({})).every((url) => !/publication_year:|submittedDate:|&year=/.test(url)));
  });

  test("the same answers give the same order", async () => {
    const run = async () => { const fake = web(); return (await searchWorks(new RegistryClient({ net: fake.net, now: fake.now, sleep: fake.sleep }), { query: "retrieval", registries: ["dblp", "openalex"], limit: 2 })).candidates.map(({ id }) => id); };
    assert.deepEqual(await run(), await run());
    assert.equal((await run()).length, 2);
  });

  test("a registry that nobody can search in is an error, and one that does not answer is on record without a result", async () => {
    const search = (registries: string[], reply?: { body: string }) => { const fake = new FakeWeb(() => reply); return searchWorks(new RegistryClient({ net: fake.net, now: fake.now, sleep: fake.sleep }), { query: "dense", registries: registries as never, limit: 5 }); };
    for (const registries of [[], ["dblp", "scopus"]]) await assert.rejects(search(registries), RangeError);
    for (const [registry, reply] of [["dblp", undefined], ["semantic_scholar", undefined], ["semantic_scholar", { body: "<html>" }]] as const) {
      const { candidates, facts } = await search([registry], reply);
      assert.deepEqual([candidates, facts.results, facts.responses.length], [[], [], 1], registry);
    }
  });

  test("Semantic Scholar suggests candidates and leaves only a hash", async () => {
    const body = JSON.stringify({ total: 7, data: [{ paperId: "a".repeat(40), title: "Dense Retrieval", year: 2020, venue: "Nature", authors: [{ name: "Ann Doe" }], externalIds: { DOI: "10.1000/A", ArXiv: "2001.00001" }, openAccessPdf: { url: "https://example.org/a.pdf" } }] });
    const fake = new FakeWeb((url) => (url.includes("semanticscholar") ? { body } : undefined));
    const { candidates, facts } = await searchWorks(new RegistryClient({ net: fake.net, now: fake.now, sleep: fake.sleep, semanticScholarKey: "SECRET" }), { query: "dense", registries: ["semantic_scholar"], limit: 5 });
    assert.deepEqual([candidates[0]!.id, candidates[0]!.openAccessPdf, facts.results[0]!.count], ["doi:10.1000/a", "https://example.org/a.pdf", 7]);
    const [response] = facts.responses;
    assert.ok(response!.fetch.outcome === "ok" && !("body" in response!.fetch) && !JSON.stringify(facts).includes("SECRET"));
    assert.equal(fake.requests[0]!.headers["x-api-key"], "SECRET");
    assert.ok(response!.fetch.outcome === "ok" && !fake.blobs.has(response!.fetch.sha256), "their terms forbid a copy");
  });
});
