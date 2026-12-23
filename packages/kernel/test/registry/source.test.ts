// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { SourceId } from "@keraia/schema";
import { Answers, type CslItem, deriveSource, deriveSourceChecks, entryChecks } from "../../src/registry/index.ts";
import { forAll } from "../support/random.ts";
import { FakeRegistries, type FakeWork, reread, settle } from "../support/registry.ts";

const PAPER: FakeWork = { title: "Learning to Weigh Evidence from Many Registries", authors: ["Ann Author", "Bob Writer"], year: 2019, venue: "ICML", doi: "10.1000/paper", dblp: "conf/icml/AuthorW19", type: "proceedings-article" };
const PREPRINT: FakeWork = { title: PAPER.title, authors: PAPER.authors, year: 2018, venue: "CoRR", arxiv: "1801.00001", dblp: "journals/corr/abs-1801-00001", publishedDoi: "10.1000/paper" };
const candidate = (item: Partial<CslItem> = {}): CslItem => ({ type: "document", title: PAPER.title, author: [{ family: "Author", given: "Ann" }, { family: "Writer", given: "Bob" }], issued: { "date-parts": [[2019]] }, ...item });
const describeWork = (item: CslItem, works: FakeWork[], down: string[] = []) => {
  const registries = new FakeRegistries(...works);
  for (const name of down) registries.down.add(name);
  return settle((known) => deriveSource(item, known), registries);
};

describe("a source", () => {
  test("is registered under the DOI of the published version, also when a preprint was found", () => {
    const source = describeWork(candidate({ DOI: "10.48550/arxiv.1801.00001", issued: { "date-parts": [[2018]] } }), [PAPER, PREPRINT]);
    assert.deepEqual([source.id, source.versions, source.cslOrigin, source.csl?.title, source.csl?.DOI], ["doi:10.1000/paper", { published: "doi:10.1000/paper", preprints: ["arxiv:1801.00001"] }, "doi-negotiation", PAPER.title, "10.1000/paper"]);
    assert.ok(source.aliases.includes("arxiv:1801.00001") && !source.aliases.includes(source.id!));
    assert.deepEqual([source.identity.verdict, source.retraction.verdict], ["pass", "pass"]);
  });

  test("a bare identifier is enough", () => {
    const source = describeWork({ type: "document", DOI: "10.1000/paper" }, [PAPER]);
    assert.deepEqual([source.id, source.csl?.title, source.identity.verdict, source.versions], ["doi:10.1000/paper", PAPER.title, "pass", { published: "doi:10.1000/paper", preprints: [] }]);
  });

  test("a formula that the publisher filed twice is in the title of the source once", () => {
    const work: FakeWork = { ...PAPER, title: "The Mod k Chromatic Index of Graphs is O(k)", filed: { crossref: "The mod k $k$ chromatic index of graphs is O(k) $O(k)$", openalex: "The mod k k chromatic index of graphs is O ( k ) O(k)" } };
    const { csl, identity } = describeWork({ type: "document", DOI: "10.1000/paper" }, [work]);
    assert.deepEqual([csl?.title, identity.verdict], ["The mod k chromatic index of graphs is O(k)", "pass"]);
  });

  test("an identifier of another work than the rest of the candidate makes no source", () => {
    const other: FakeWork = { title: "Corrosion of Steel in Sea Water", authors: ["Cy Welder"], year: 1987, venue: "Corrosion", doi: "10.1000/steel" };
    const id = { type: "document", DOI: "10.1000/steel" };
    const cases: [CslItem, string][] = [[{ ...id, title: PAPER.title }, "identifier_conflict"], [{ ...id, author: [{ family: "Author", given: "Ann" }] }, "identifier_conflict"], [{ ...id, URL: "https://arxiv.org/abs/1801.00001" }, "ambiguous_match"]];
    for (const [item, reason] of cases) assert.deepEqual([describeWork(item, [PAPER, PREPRINT, other]).id, describeWork(item, [PAPER, PREPRINT, other]).identity.reason], [undefined, reason], JSON.stringify(item));
  });

  test("a preprint that was never published keeps its arXiv ID", () => {
    const { publishedDoi: _, ...alone } = PREPRINT;
    const source = describeWork({ type: "article", URL: "https://arxiv.org/abs/1801.00001" }, [alone]);
    assert.deepEqual([source.id, source.versions, source.cslOrigin], ["arxiv:1801.00001", { preprints: ["arxiv:1801.00001"] }, "doi-negotiation"]);
  });

  test("a preprint does not become the other work whose DOI its authors stated by mistake", () => {
    const other: FakeWork = { title: "Corrosion of Steel in Sea Water", authors: ["Cy Welder"], year: 1987, venue: "Corrosion", doi: "10.1000/steel", dblp: "journals/x/1" };
    const source = describeWork({ type: "article", URL: "https://arxiv.org/abs/1801.00001" }, [{ ...PREPRINT, publishedDoi: other.doi! }, other]);
    assert.deepEqual([source.id, source.csl?.title, source.aliases.includes("doi:10.1000/steel"), source.versions], ["arxiv:1801.00001", PREPRINT.title, false, { preprints: ["arxiv:1801.00001"] }]);
  });

  test("a book is not replaced by an article of its author with the same title", () => {
    const book: FakeWork = { title: "Statistical Learning of Everything", authors: ["Ann Author"], year: 2019, doi: "10.1000/book", type: "book" };
    const article: FakeWork = { ...book, doi: "10.1000/article", type: "journal-article", dblp: "journals/x/1", venue: "Nature" };
    assert.equal(describeWork({ type: "book", DOI: "10.1000/book" }, [book, article]).id, "doi:10.1000/book");
  });

  test("without a DOI the CSL is built from the record of a registry", () => {
    const work: FakeWork = { title: PAPER.title, authors: PAPER.authors, year: 2019, venue: "ICLR", dblp: "conf/iclr/1" };
    const source = describeWork(candidate({ type: "paper-conference" }), [work]);
    assert.deepEqual([source.id, source.cslOrigin, source.csl], ["dblp:conf/iclr/1", "registry", { type: "paper-conference", title: PAPER.title, author: [{ family: "Author", given: "Ann" }, { family: "Writer", given: "Bob" }], issued: { "date-parts": [[2019]] }, "container-title": "ICLR" }]);
    assert.equal(source.identity.verdict, "pass", "OpenAlex has a record of it too");
  });

  test("the registry that supplied the metadata does not confirm it: that takes a second record", () => {
    const only: FakeWork = { ...PAPER, openalex: { unknown: true } };
    delete only.dblp;
    assert.deepEqual([describeWork({ type: "document", DOI: "10.1000/paper" }, [only]).identity.verdict, describeWork({ type: "document", DOI: "10.1000/paper" }, [only]).identity.reason], ["inconclusive", "no_independent_record"]);
    assert.equal(describeWork({ type: "document", DOI: "10.1000/paper" }, [{ ...only, dblp: PAPER.dblp! }]).identity.verdict, "pass");
    assert.equal(describeWork({ type: "document", DOI: "10.1000/paper" }, [{ ...only, openalex: {} }]).identity.verdict, "pass", "OpenAlex has this title under this DOI");
    assert.equal(describeWork({ type: "document", DOI: "10.1000/paper" }, [PAPER], ["openalex", "dblp"]).identity.reason, "registry_unavailable");
  });

  test("a work nobody knows is not a source", () => {
    const source = describeWork(candidate({ title: "A Title that Stands in No Registry of the World" }), [PAPER]);
    assert.deepEqual([source.id, source.csl, source.identity.verdict], [undefined, undefined, "inconclusive"]);
    assert.equal(describeWork({ type: "document", DOI: "10.1000/none" }, [PAPER]).identity.reason, "identifier_not_found");
  });

  test("property: the same responses describe the same source", () => {
    forAll(150, (random) => {
      const item = random.pick([candidate(), candidate({ DOI: PAPER.doi! }), candidate({ DOI: "10.48550/arxiv.1801.00001" }), { type: "document", DOI: PAPER.doi! }]);
      const source = describeWork(item, [{ ...PAPER, notices: random.pick([[], ["retraction"]]) }, PREPRINT], ["doi.org", "crossref", "datacite", "openalex", "dblp", "arxiv"].filter(() => random.next() < 0.2));
      assert.deepEqual(deriveSource(item, new Answers(source.responses.map(reread))), source);
      if (source.id && source.csl) {
        const { identity, retraction, version } = deriveSourceChecks({ id: source.id, aliases: source.aliases, csl: source.csl }, new Answers(entryChecks(source).flatMap(({ responses }) => responses ?? []).map(reread)));
        assert.deepEqual([identity, retraction, version], [source.identity, source.retraction, source.version], "with the responses of the checks alone");
      }
      for (const id of [source.id, ...source.aliases] as SourceId[]) if (id) assert.match(id, /^[a-z0-9]+:\S+$/);
    });
  });
});

