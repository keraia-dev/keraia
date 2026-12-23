// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CheckRecord, assertValid } from "@keraia/schema";
import { Answers, type CslItem, deriveEntry, entryChecks } from "../../src/registry/index.ts";
import { ulid } from "../support/events.ts";
import { forAll } from "../support/random.ts";
import { FakeRegistries, type FakeWork, reread, settle } from "../support/registry.ts";

const PAPER: FakeWork = { title: "Learning to Weigh Evidence from Many Registries", authors: ["Ann Author", "Bob Writer"], year: 2019, venue: "ICML", doi: "10.1000/paper", dblp: "conf/icml/AuthorW19", type: "proceedings-article" };
const PREPRINT: FakeWork = { title: PAPER.title, authors: PAPER.authors, year: 2018, venue: "CoRR", arxiv: "1801.00001", dblp: "journals/corr/abs-1801-00001" };
const OTHER: FakeWork = { title: "Something Completely Unrelated to Evidence", authors: ["Carl Third"], year: 2001, venue: "Nature", doi: "10.1000/other" };
const cite = (item: Partial<CslItem> = {}): CslItem => ({ type: "paper-conference", title: PAPER.title, author: [{ family: "Author", given: "Ann" }, { family: "Writer", given: "Bob" }], issued: { "date-parts": [[2019]] }, "container-title": "ICML", ...item });
const check = (item: CslItem, ...works: FakeWork[]) => settle((known) => deriveEntry(item, known), new FakeRegistries(...works));

describe("an entry", () => {
  test("passes only if the work is the right one and nobody retracted it", () => {
    assert.equal(check(cite({ DOI: PAPER.doi! }), PAPER, PREPRINT).verdict, "pass");
    assert.equal(check(cite({ DOI: PAPER.doi! }), { ...PAPER, notices: ["retraction"] }).verdict, "fail");
    assert.equal(check(cite({ DOI: PAPER.doi! }), { ...PAPER, notices: ["obliteration"] }).verdict, "inconclusive");
    assert.deepEqual(check(cite(), PAPER, PREPRINT).ids, ["doi:10.1000/paper", "dblp:conf/icml/AuthorW19", "arxiv:1801.00001", "dblp:journals/corr/abs-1801-00001"]);
  });

  test("with a wrong year is still checked for a retraction, with the DOI of another work it is not", () => {
    const wrongYear = check(cite({ DOI: PAPER.doi!, issued: { "date-parts": [[2003]] } }), { ...PAPER, notices: ["retraction"] });
    assert.deepEqual([wrongYear.identity.reason, wrongYear.retraction.reason], ["year_mismatch", "retracted"]);
    const conflict = check(cite({ DOI: OTHER.doi! }), PAPER, { ...OTHER, notices: ["retraction"] });
    assert.deepEqual([conflict.identity.reason, conflict.retraction.reason, conflict.ids], ["identifier_conflict", "no_identifier", []]);
  });

  test("that names a journal cites the article there, also if its only identifier is the one of the preprint", () => {
    const retracted: FakeWork = { ...PAPER, venue: "Nature", type: "journal-article", notices: ["retraction"] };
    delete retracted.dblp;
    const cited = cite({ type: "article-journal", "container-title": "Nature", URL: "https://arxiv.org/abs/1801.00001" });
    const linked = check(cited, retracted, { ...PREPRINT, publishedDoi: PAPER.doi! });
    assert.deepEqual([linked.verdict, linked.identity.verdict, linked.retraction.reason, linked.retraction.flags], ["fail", "pass", "retracted", []]);
    const elsewhere = check({ ...cited, "container-title": "Journal of Theoretical Biology" }, retracted, { ...PREPRINT, publishedDoi: PAPER.doi! });
    assert.deepEqual([elsewhere.verdict, elsewhere.retraction.flags], ["pass", ["other_version_retracted"]], "it was retracted in Nature, not there");
    const biology: FakeWork = { ...PAPER, year: 2018, venue: "bioRxiv", type: "posted-content", doi: "10.1101/2018.01.01.123456", publishedDoi: PAPER.doi! };
    delete biology.dblp;
    for (const journal of ["Nature", "bioRxiv"]) {
      const { verdict, identity, retraction } = check(cite({ type: "article-journal", "container-title": journal, DOI: biology.doi! }), retracted, biology);
      assert.deepEqual([verdict, identity.verdict, retraction.reason, retraction.flags], journal === "Nature" ? ["fail", "pass", "retracted", []] : ["pass", "pass", undefined, ["other_version_retracted"]], `the DOI of a preprint cited as ${journal}`);
    }
    const { "container-title": _, ...unpublished } = cited;
    assert.deepEqual(check({ ...unpublished, type: "article" }, retracted, { ...PREPRINT, publishedDoi: PAPER.doi! }).retraction.flags, ["other_version_retracted"]);
  });

  test("without a DOI is looked up for a retraction where it was identified, or by the title it really has", () => {
    const { doi: _, ...work } = PAPER;
    const { dblp: __, ...journal } = { ...work, venue: "Journal of Odd Things" };
    for (const [known, id] of [[work, "dblp:conf/icml/AuthorW19"], [journal, "openalex:W1"]] as const) for (const title of [work.title, "Learning to Weigh Evidence from Many Registires"]) {
      const cited = cite({ title, "container-title": known.venue! });
      const clean = check(cited, known);
      assert.deepEqual([clean.verdict, clean.identity.resolved], ["pass", id], title);
      assert.equal(check(cited, { ...known, openalex: { retracted: true } }).retraction.reason, "registries_disagree", title);
    }
  });

  test("that names an edition is looked up without it: every registry writes it in its own way", () => {
    const { doi: _, ...book }: FakeWork = { ...PAPER, title: "Introduction to Weighing Evidence, 3rd Edition", venue: "MIT Press", type: "book" };
    const { dblp: __, ...elsewhere } = { ...book, title: "Introduction to weighing evidence" };
    for (const title of ["Introduction to Weighing Evidence", "Introduction to Weighing Evidence, Third Edition", "Introduction to Weighing Evidence (3rd ed.)"]) {
      const { "container-title": _, ...cited } = cite({ type: "book", title });
      assert.deepEqual([check(cited, { ...book, openalex: { unknown: true } }, elsewhere).verdict, check(cited, elsewhere).verdict], ["pass", "pass"], title);
    }
  });

  test("a copy in a repository does not stand in for a retracted article, also when nobody answers for the article", () => {
    const { dblp: _, ...article }: FakeWork = { ...PAPER, venue: "The Journal", type: "journal-article", notices: ["retraction"], openalex: { unknown: true } };
    const { doi: __, notices: ___, ...copy } = article;
    const registries = new FakeRegistries({ ...copy, openalex: {} }, article);
    const cited = cite({ type: "article-journal", "container-title": "The Journal" });
    const result = () => { const { verdict, identity, retraction } = settle((known) => deriveEntry(cited, known), registries); return [verdict, identity.reason ?? retraction.reason]; };
    assert.deepEqual(result(), ["fail", "retracted"]);
    registries.down.add("crossref");
    assert.deepEqual(result(), ["inconclusive", "registry_unavailable"]);
    // The journal tells them apart, not the kind: OpenAlex has the FAIR principles as `other`, and an upload of them to Zenodo as an article.
    const uploaded = check(cited, { ...copy, doi: "10.5281/zenodo.1", agency: "DataCite", venue: "Zenodo", openalex: { type: "article" } }, { ...article, openalex: { type: "other" } });
    assert.deepEqual([uploaded.identity.resolved, uploaded.verdict, uploaded.retraction.reason], [`doi:${article.doi}`, "fail", "retracted"]);
  });

  test("that names a DOI from before the journal moved is still found to be retracted", () => {
    const moved: FakeWork = { ...PAPER, venue: "The Journal", type: "journal-article", doi: "10.1057/jors.1986.163", aliases: ["10.2307/2582282"], notices: ["retraction"] };
    const { verdict, retraction } = check(cite({ type: "article-journal", "container-title": "The Journal", DOI: "10.2307/2582282" }), moved);
    assert.deepEqual([verdict, retraction.reason], ["fail", "retracted"]);
  });

  test("a published version is advice, not an error", () => {
    const preprint = check(cite({ type: "article", "container-title": "arXiv preprint arXiv:1801.00001", issued: { "date-parts": [[2018]] } }), PAPER, PREPRINT);
    assert.deepEqual([preprint.verdict, preprint.version.reason, preprint.version.resolved], ["pass", "published_version", "doi:10.1000/paper"]);
  });

  test("property: its three checks are valid records, and with their responses alone verify gets the same", () => {
    forAll(150, (random) => {
      const item = random.pick([cite(), cite({ DOI: PAPER.doi! }), cite({ DOI: OTHER.doi! }), cite({ DOI: "10.1000/none" }), cite({ type: "article", "container-title": "arXiv preprint arXiv:1801.00001" }), cite({ title: "Learning to Weigh Nothing from Many Places" }), cite({ author: [{ family: "Nobody" }] })]);
      const registries = new FakeRegistries({ ...PAPER, notices: random.pick([[], ["retraction"], ["erratum"], ["retraction", "reinstatement"]]) }, PREPRINT, OTHER);
      for (const name of ["doi.org", "crossref", "datacite", "openalex", "dblp", "arxiv"]) if (random.next() < 0.2) registries.down.add(name);
      const checks = entryChecks(settle((known) => deriveEntry(item, known), registries));
      for (const one of checks) assertValid(CheckRecord, { check: ulid(1), target: { bibliography: ulid(2), entry: 0 }, ...one }, one.code);
      const recorded = new Answers(checks.flatMap(({ responses }) => responses ?? []).map(reread));
      assert.deepEqual(entryChecks(deriveEntry(item, recorded)), checks);
    });
  });
});
