// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { SourceId } from "@keraia/schema";
import { Answers, type CslItem, RETRACTION_ALGORITHM, claimedWork, deriveIdentity, deriveRetraction, deriveSnapshotIdentity, deriveVersion, draftCheck } from "../../src/registry/index.ts";
import { forAll } from "../support/random.ts";
import { FakeRegistries, type FakeWork, answer, reread, sample, settle, silent } from "../support/registry.ts";

const PAPER: FakeWork = { title: "A Study of Stable Things in the World", authors: ["Ann Author", "Bob Writer"], year: 2019, venue: "Nature", doi: "10.1000/paper" };
const PREPRINT: FakeWork = { title: PAPER.title, authors: PAPER.authors, year: 2018, venue: "CoRR", arxiv: "1801.00001", dblp: "journals/corr/abs-1801-00001", latest: 3 };

const retraction = (work: FakeWork, down: string[] = [], id: SourceId = work.doi ? `doi:${work.doi}` : `arxiv:${work.arxiv}`) => {
  const registries = new FakeRegistries(work);
  for (const name of down) registries.down.add(name);
  const { verdict, reason, flags } = settle((known) => deriveRetraction(id, [], known), registries);
  return [reason === undefined ? verdict : `${verdict}: ${reason}`, ...flags].join(" + ");
};

describe("D-RETRACT", () => {
  test("a notice of the registry fails the work, whatever it is called", () => {
    assert.equal(retraction({ ...PAPER, notices: ["retraction"] }), "fail: retracted");
    assert.equal(retraction({ ...PAPER, notices: ["erratum", "retration"] }), "fail: retracted + correction");
    assert.equal(retraction({ ...PAPER, notices: ["withdrawal"] }), "fail: withdrawn");
    assert.equal(retraction({ ...PAPER, title: `RETRACTED: ${PAPER.title}` }), "fail: retracted");
    assert.equal(retraction({ ...PREPRINT, withdrawn: true }), "fail: withdrawn");
  });

  test("a retraction that only the title shows is one, whatever the publisher filed", () => {
    for (const prefix of ["Retracted Chapter: ", "Notice of Retraction: "]) assert.equal(retraction({ ...PAPER, title: prefix + PAPER.title }), "fail: retracted", prefix);
    for (const prefix of ["WITHDRAWN: ", "TEMPORARY REMOVAL: "]) assert.equal(retraction({ ...PAPER, title: prefix + PAPER.title, notices: ["erratum"] }), "fail: withdrawn + correction", prefix);
    assert.equal(retraction({ ...PAPER, title: `Notice of Violation of IEEE Publication Principles: ${PAPER.title}` }), "pass + concern");
  });

  test("retracted and replaced is said as such, with the notice and its number in Retraction Watch", () => {
    const [doi, notice] = ["10.1001/jama.2018.12615", "10.1001/jama.2019.0167"];
    const known = [
      answer({ ask: "agency", dois: [doi] }, [{ DOI: doi, RA: "Crossref" }]), answer({ ask: "dois", registry: "crossref", dois: [doi] }, sample("crossref-list-retracted.json")),
      answer({ ask: "dois", registry: "openalex", dois: [doi] }, sample("openalex-work-404.json"), { status: 404 }),
    ];
    const open = deriveRetraction(`doi:${doi}`, [], new Answers(known));
    assert.deepEqual(open.open, [{ ask: "dois", registry: "crossref", dois: [notice] }]);
    const { verdict, reason, flags, notices } = deriveRetraction(`doi:${doi}`, [], new Answers([...known, answer(open.open[0]!, sample("crossref-list-retracted.json"))]));
    assert.deepEqual([verdict, reason, flags], ["fail", "retracted", ["replaced"]]);
    assert.deepEqual(notices, [{ effect: "retracted", type: "retraction", date: "2019-03-26", doi: notice, record: "20190" }]);
    const unread = deriveRetraction(`doi:${doi}`, [], new Answers([...known, silent(open.open[0]!)]));
    assert.deepEqual([unread.verdict, unread.reason, unread.flags], ["fail", "retracted", []], "the retraction stands also when nobody can read the notice");
  });

  test("nothing is concluded while a question is open", () => {
    const registries = new FakeRegistries({ ...PAPER, notices: ["retraction"] }, { ...PREPRINT, publishedDoi: PAPER.doi! });
    const claim = claimedWork({ type: "article", title: PREPRINT.title, author: [{ family: "Author", given: "Ann" }, { family: "Writer", given: "Bob" }], issued: { "date-parts": [[2018]] }, "container-title": "arXiv preprint arXiv:1801.00001" });
    for (const derive of [(known: Answers) => deriveRetraction(`doi:${PAPER.doi}`, [], known), (known: Answers) => deriveVersion(claim, [], known), (known: Answers) => deriveIdentity(claim, known)]) {
      const known = new Answers();
      let [steps, result] = [0, derive(known)];
      for (; result.open.length > 0; result = derive(known), steps++) {
        assert.deepEqual([result.verdict, result.reason, result.flags], ["inconclusive", "registry_unavailable", []]);
        known.add(registries.answer(result.open.at(-1)!));
      }
      assert.ok(steps > 0);
    }
  });

  test("a retraction stands also when the other registry is silent or has not noticed", () => {
    assert.equal(retraction({ ...PAPER, notices: ["retraction"] }, ["openalex"]), "fail: retracted");
    assert.equal(retraction({ ...PREPRINT, withdrawn: true }, ["datacite"]), "fail: withdrawn");
  });

  test("corrections and concerns are flags of a pass", () => {
    assert.equal(retraction(PAPER), "pass");
    assert.equal(retraction({ ...PAPER, notices: ["erratum"] }), "pass + correction");
    assert.equal(retraction({ ...PAPER, notices: ["expression_of_concern", "correction"] }), "pass + concern + correction");
    assert.equal(retraction({ ...PAPER, notices: ["retraction", "reinstatement"] }), "pass + concern", "the later notice counts, and the reader is warned");
  });

  test("of retractions and reinstatements the last one counts", () => {
    const doi = "10.1000/paper";
    const check = (...notices: [type: string, date: string][]) => draftCheck("D-RETRACT", RETRACTION_ALGORITHM, deriveRetraction(`doi:${doi}`, [], new Answers([
      answer({ ask: "agency", dois: [doi] }, [{ DOI: doi, RA: "Crossref" }]),
      answer({ ask: "dois", registry: "crossref", dois: [doi] }, { status: "ok", "message-type": "work-list", message: { "total-results": 1, items: [{ DOI: doi, title: ["T"], type: "journal-article", "updated-by": notices.map(([type, date]) => ({ type, DOI: "10.1000/n", updated: { "date-time": `${date}T00:00:00Z` } })) }] } }),
      answer({ ask: "dois", registry: "openalex", dois: [doi] }, sample("openalex-work-404.json"), { status: 404 }),
      answer({ ask: "dois", registry: "crossref", dois: ["10.1000/n"] }, sample("crossref-list-empty.json")),
    ])));
    const reinstated = check(["retraction", "2020-01-01"], ["reinstatement", "2021-01-01"]);
    assert.deepEqual([reinstated.verdict, "reinstated" in reinstated && reinstated.reinstated], ["pass", true], "only a pass that says so ends a retraction in the ledger");
    assert.equal(check(["retraction", "2020-01-01"], ["reinstatement", "2021-01-01"], ["retraction", "2022-01-01"]).verdict, "fail");
    assert.ok(!("reinstated" in check()) && !("reinstated" in check(["erratum", "2020-01-01"])));
  });

  test("a notice of an unknown type is not read as clean", () => {
    assert.equal(retraction({ ...PAPER, notices: ["obliteration"] }), "inconclusive: unrecognized_notice");
    assert.equal(retraction({ ...PAPER, notices: ["obliteration", "retraction"] }), "fail: retracted");
  });

  test("clean is said only when both registries said so", () => {
    for (const down of ["crossref", "openalex"]) assert.equal(retraction(PAPER, [down]), "inconclusive: registry_unavailable", down);
    assert.equal(retraction({ ...PAPER, openalex: { unknown: true } }), "pass", "a registry that does not have the work has no notice either");
    assert.equal(retraction(PAPER, [], "dblp:conf/x/1"), "inconclusive: no_identifier");
  });

  test("a work without a DOI is looked up by title in the one registry that may know", () => {
    const work: FakeWork = { title: PAPER.title, authors: PAPER.authors, year: 2019, venue: "ICLR", dblp: "conf/iclr/1" };
    const claim = claimedWork({ type: "paper-conference", title: work.title, author: [{ family: "Author", given: "Ann" }, { family: "Writer", given: "Bob" }], issued: { "date-parts": [[2019]] } });
    const status = (one: FakeWork, down: string[] = [], others: SourceId[] = []) => {
      const registries = new FakeRegistries(one);
      for (const name of down) registries.down.add(name);
      return settle((known) => deriveRetraction("dblp:conf/iclr/1", others, known, claim), registries);
    };
    assert.equal(status(work).verdict, "pass");
    assert.equal(status(work, ["openalex"]).reason, "registry_unavailable");
    assert.equal(status({ ...work, openalex: { unknown: true } }).reason, "no_identifier");
    assert.equal(status({ ...work, openalex: { retracted: true } }).reason, "registries_disagree");
    // OpenAlex has `Jiaqi Chen` where the paper says `Jonathan Chen`, or lists the authors in another order.
    assert.equal(status({ ...work, authors: ["Ann Author", "Robin Scribe"] }).verdict, "pass", "most of the people are the same");
    assert.equal(status({ ...work, authors: ["Jane Doe", "Robin Scribe"] }).reason, "no_identifier", "a namesake");
  });

  test("a preprint that is cited as an article is not clean while nobody knows whether the article was retracted", () => {
    const claim = claimedWork({ type: "article-journal", title: PAPER.title, author: [{ family: "Author", given: "Ann" }, { family: "Writer", given: "Bob" }], issued: { "date-parts": [[2019]] }, "container-title": "Nature" });
    const status = (article: FakeWork, down: string[] = [], cited = claim) => {
      const registries = new FakeRegistries(article, { ...PREPRINT, publishedDoi: PAPER.doi! });
      for (const name of down) registries.down.add(name);
      const { verdict, reason } = settle((known) => deriveRetraction(`arxiv:${PREPRINT.arxiv}`, [], known, cited), registries);
      return reason ?? verdict;
    };
    const retracted: FakeWork = { ...PAPER, notices: ["retraction"] };
    assert.deepEqual([status(retracted), status(retracted, ["crossref"]), status(retracted, ["crossref", "doi.org"])], ["retracted", "registry_unavailable", "registry_unavailable"]);
    assert.deepEqual([status(PAPER), status({ ...PAPER, venue: "Science" })], ["pass", "pass"]);
    const { venue: _, ...unplaced } = claim;
    assert.equal(status(PAPER, ["crossref"], unplaced), "pass", "who cites the preprint itself needs no word about the article");
  });

  test("one record without a notice is not clean while another one is missing", () => {
    const [clean, retracted]: FakeWork[] = [{ title: PAPER.title, authors: PAPER.authors, year: 2019, venue: "ICLR", dblp: "conf/iclr/1" }, { title: PAPER.title, authors: PAPER.authors, year: 2019, venue: "ICLR", openalex: { retracted: true } }];
    const claim = claimedWork({ type: "paper-conference", title: PAPER.title, author: [{ family: "Author", given: "Ann" }, { family: "Writer", given: "Bob" }], issued: { "date-parts": [[2019]] } });
    const status = (works: FakeWork[], unread?: string) => {
      const registries = new FakeRegistries(...works);
      const { verdict, reason } = settle((known) => deriveRetraction("dblp:conf/iclr/1", [], known, claim), { answer: (question) => (question.ask === "openalex" && question.id === unread ? silent(question) : registries.answer(question)) } as FakeRegistries);
      return reason ?? verdict;
    };
    assert.equal(status([clean!, clean!]), "pass");
    assert.equal(status([clean!, retracted!]), "registries_disagree");
    assert.equal(status([clean!, retracted!], "W2"), "registry_unavailable");
    assert.equal(status([clean!, retracted!], "W1"), "registries_disagree", "one that was retracted is enough for a doubt");
    // A list that was cut, and on it only a record that has one of the authors wrong.
    const crowd = Array.from({ length: 250 }, (_, i): FakeWork => ({ title: `${PAPER.title} Number${i}`, authors: PAPER.authors, year: 2001 }));
    assert.equal(status([{ ...clean!, authors: ["Ann Author", "Robin Scribe"] }, ...crowd]), "ambiguous_match");
    assert.equal(status([clean!, ...crowd]), "pass", "the work itself is on it");
  });

  test("registries that disagree are reported as such, never as a retraction and never as clean", () => {
    assert.equal(retraction({ ...PAPER, openalex: { retracted: true } }), "inconclusive: registries_disagree + concern");
    // Real cases: reinstated by the journal but still retracted in OpenAlex, and retracted without a notice in Crossref.
    for (const [doi, name] of [["10.1001/jamanetworkopen.2022.31321", "openalex-work-reinstated.json"], ["10.1109/qr2mse.2013.6626010", "openalex-work-retracted-no-notice.json"]] as const) {
      const work = JSON.parse(new TextDecoder().decode(sample(name)));
      const known = new Answers([
        answer({ ask: "agency", dois: [doi] }, [{ DOI: doi, RA: "Crossref" }]),
        answer({ ask: "dois", registry: "crossref", dois: [doi] }, { status: "ok", "message-type": "work-list", message: { "total-results": 1, items: [{ DOI: doi, title: [work.display_name], type: "journal-article" }] } }),
        answer({ ask: "dois", registry: "openalex", dois: [doi] }, work),
      ]);
      const { verdict, reason } = deriveRetraction(`doi:${doi}`, [], known);
      assert.deepEqual([verdict, reason], ["inconclusive", "registries_disagree"], doi);
    }
  });

  test("a notice on another form of the work is a flag: it does not retract the cited one", () => {
    const retracted: FakeWork = { ...PAPER, notices: ["retraction"] };
    const of = (cited: SourceId, other: SourceId, ...works: FakeWork[]) => { const { verdict, reason, flags } = settle((known) => deriveRetraction(cited, [other], known), new FakeRegistries(...works)); return [verdict, reason, flags]; };
    assert.deepEqual(of("arxiv:1801.00001", "doi:10.1000/paper", retracted, PREPRINT), ["pass", undefined, ["other_version_retracted"]]);
    assert.deepEqual(of("doi:10.1000/paper", "arxiv:1801.00001", PAPER, { ...PREPRINT, withdrawn: true }), ["pass", undefined, ["other_version_retracted"]]);
    assert.deepEqual(of("doi:10.1000/paper", "arxiv:1801.00001", retracted, PREPRINT), ["fail", "retracted", []]);
    assert.deepEqual(of("doi:10.1000/paper", "arxiv:1801.00001", PAPER, { ...PREPRINT, openalex: { retracted: true } }), ["pass", undefined, []], "nor does what OpenAlex alone says of the other form cast doubt on this one");
  });

  test("OpenAlex answers for a preprint with the record of its article, and that is another form too", () => {
    const known = new Answers([
      answer({ ask: "agency", dois: ["10.1101/2020.06.11.145862"] }, [{ DOI: "10.1101/2020.06.11.145862", RA: "Crossref" }]),
      answer({ ask: "dois", registry: "crossref", dois: ["10.1101/2020.06.11.145862"] }, { status: "ok", "message-type": "work-list", message: { "total-results": 1, items: [{ DOI: "10.1101/2020.06.11.145862", title: ["T"], type: "posted-content" }] } }),
      answer({ ask: "dois", registry: "openalex", dois: ["10.1101/2020.06.11.145862"] }, { id: "https://openalex.org/W9", doi: "https://doi.org/10.1371/journal.ppat.1008690", display_name: "T", is_retracted: true, locations: [{ landing_page_url: "https://doi.org/10.1371/journal.ppat.1008690" }, { landing_page_url: "https://doi.org/10.1101/2020.06.11.145862" }] }),
    ]);
    const { verdict, flags } = deriveRetraction("doi:10.1101/2020.06.11.145862", [], known);
    assert.deepEqual([verdict, flags], ["pass", ["other_version_retracted"]]);
  });

  test("a work without a DOI is found through the DOI of its preprint, without a search", () => {
    const work: FakeWork = { title: PAPER.title, authors: PAPER.authors, year: 2019, venue: "ICLR", dblp: "conf/iclr/1" };
    const registries = new FakeRegistries(work, PREPRINT);
    const result = settle((known) => deriveRetraction("dblp:conf/iclr/1", ["arxiv:1801.00001"], known, claimedWork({ type: "paper-conference", title: work.title })), registries);
    assert.equal(result.verdict, "pass");
    assert.ok(!result.evidence.some(({ fetch }) => fetch.url.includes("autocomplete")));
  });

  test("property: silence turns clean into unknown, and a recorded verdict repeats itself", () => {
    const names = ["doi.org", "crossref", "datacite", "openalex", "arxiv"];
    forAll(200, (random) => {
      const work: FakeWork = { ...(random.next() < 0.5 ? PAPER : PREPRINT), notices: random.next() < 0.5 ? ["correction"] : [], openalex: { retracted: random.next() < 0.3 } };
      const registries = new FakeRegistries(work);
      for (const name of names) if (random.next() < 0.3) registries.down.add(name);
      const id: SourceId = work.doi ? `doi:${work.doi}` : `arxiv:${work.arxiv}`;
      const result = settle((known) => deriveRetraction(id, [], known), registries);
      assert.notEqual(result.verdict, "fail", "nobody but the publisher or arXiv retracts");
      if (result.verdict === "pass") assert.ok(!registries.down.has("openalex"));
      assert.deepEqual(deriveRetraction(id, [], new Answers(result.evidence.map(reread))), result);
    });
  });
});

describe("D-VERSION", () => {
  const cite = (item: Partial<CslItem>): CslItem => ({ type: "article", title: PAPER.title, author: [{ family: "Author", given: "Ann" }, { family: "Writer", given: "Bob" }], issued: { "date-parts": [[2018]] }, ...item });
  const version = (item: CslItem, ...works: FakeWork[]) => {
    const registries = new FakeRegistries(...works);
    const claim = claimedWork(item);
    const result = settle((known) => { const identity = deriveIdentity(claim, known); return identity.open.length > 0 ? { ...identity, open: identity.open } : deriveVersion(claim, identity.works, known); }, registries);
    return [result.reason === undefined ? result.verdict : `${result.verdict}: ${result.reason}`, "resolved" in result ? result.resolved : undefined];
  };
  const asPreprint = cite({ "container-title": "arXiv preprint arXiv:1801.00001" });

  test("a preprint with a published form names it, whichever registry knows the link", () => {
    assert.deepEqual(version(asPreprint, { ...PREPRINT, publishedDoi: PAPER.doi! }, PAPER), ["fail: published_version", "doi:10.1000/paper"]);
    assert.deepEqual(version(asPreprint, PREPRINT, { ...PAPER, doi: undefined, venue: "ICML", dblp: "conf/icml/1" } as unknown as FakeWork), ["fail: published_version", "dblp:conf/icml/1"]);
    assert.deepEqual(version(asPreprint, { ...PREPRINT, openalex: { published: true } }), ["fail: published_version", "openalex:W1"]);
  });

  test("an entry that states the DOI of the article cites the article, also next to the ID of the preprint", () => {
    const both = cite({ DOI: PAPER.doi!, URL: "https://arxiv.org/abs/1801.00001" });
    assert.equal(claimedWork(both).kind, "preprint", "nothing else says that it was published");
    assert.deepEqual(version(both, { ...PREPRINT, publishedDoi: PAPER.doi! }, PAPER), ["pass", undefined]);
  });

  test("years can pass between a preprint and its publication, but it is not published before it is written", () => {
    const { doi: _, ...paper } = { ...PAPER, dblp: "conf/icml/1" };
    assert.deepEqual(version(asPreprint, PREPRINT, { ...paper, year: 2021 }), ["fail: published_version", "dblp:conf/icml/1"]);
    assert.deepEqual(version(asPreprint, PREPRINT, { ...paper, year: 2014 }), ["pass", undefined]);
    assert.deepEqual(version(asPreprint, PREPRINT, { ...paper, year: 2021, authors: ["Eva Third"] }), ["pass", undefined]);
  });

  test("a DOI that the authors of a preprint mistyped is not its published form", () => {
    const other: FakeWork = { title: "Corrosion of Steel in Sea Water", authors: ["Cy Welder"], year: 1987, venue: "Corrosion", doi: "10.1000/steel" };
    assert.deepEqual(version(asPreprint, { ...PREPRINT, publishedDoi: other.doi! }, other), ["pass", undefined]);
    assert.deepEqual(version(asPreprint, { ...PREPRINT, publishedDoi: "10.1000/nothing-there" }), ["pass", undefined]);
    assert.deepEqual(version(asPreprint, { ...PREPRINT, publishedDoi: "10.1000/renamed" }, { ...PAPER, title: "Evidence Weighed", doi: "10.1000/renamed" }), ["fail: published_version", "doi:10.1000/renamed"], "journals change titles, but the people stay");
  });

  test("a paper with a longer title is another paper", () => {
    assert.deepEqual(version(asPreprint, PREPRINT, { ...PAPER, title: `${PAPER.title}: Ten Years Later`, dblp: "journals/nature/1" }), ["pass", undefined]);
  });

  test("an old version of a preprint", () => {
    assert.deepEqual(version(cite({ "container-title": "arXiv preprint arXiv:1801.00001v1" }), PREPRINT), ["fail: newer_version", undefined]);
    assert.deepEqual(version(cite({ "container-title": "arXiv preprint arXiv:1801.00001v3" }), PREPRINT), ["pass", undefined]);
    assert.deepEqual(version(asPreprint, PREPRINT), ["pass", undefined]);
  });

  test("a published work needs no question, and a silent registry leaves it open", () => {
    assert.deepEqual(version(cite({ type: "article-journal", "container-title": "Nature", DOI: PAPER.doi!, issued: { "date-parts": [[2019]] } }), PAPER), ["pass", undefined]);
    for (const name of ["openalex", "dblp"]) {
      const registries = new FakeRegistries(PREPRINT);
      registries.down.add(name);
      const claim = claimedWork(asPreprint);
      const works = settle((known) => deriveIdentity(claim, known), registries).works;
      assert.deepEqual(settle((known) => deriveVersion(claim, works, known), registries).reason, "registry_unavailable", name);
    }
  });
});

describe("D-SNAPSHOT-ID", () => {
  const filler = "We study how things behave when nobody looks at them, and report what happens next. ".repeat(20);
  const check = (text: string, pages: [number, number][] = [[0, Array.from(text).length]], ids: SourceId[] = ["arxiv:1810.04805"]) => {
    const { verdict, reason } = deriveSnapshotIdentity({ ids, titles: ["BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding"], authors: [{ family: "Devlin", given: "Jacob" }] }, { text, pages });
    return reason === undefined ? verdict : `${verdict}: ${reason}`;
  };

  test("the title on the first two pages identifies the file, however the lines break", () => {
    assert.equal(check(`BERT: Pre-training of Deep Bidirectional Trans-\nformers for\nLanguage Understanding\nJacob Devlin\n${filler}`), "pass");
    assert.equal(check(`${"𝒳".repeat(50)}\nBERT: Pre-training of deep bidirectional transformers for language understanding\n${filler}`), "pass");
  });

  test("a title that only a later page mentions proves nothing", () => {
    const [first, second] = [filler, filler];
    const third = "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding";
    assert.equal(check(first + second + third, [[0, first.length], [first.length, first.length * 2], [first.length * 2, first.length * 2 + third.length]]), "fail: other_work");
  });

  test("the stamp of arXiv names the file, or the other file", () => {
    assert.equal(check(`arXiv:1810.04805v2 [cs.CL] 24 May 2019\n${filler}`), "pass");
    assert.equal(check(`arXiv:1706.03762v7 [cs.CL] 2 Aug 2023\nAttention Is All You Need\n${filler}`), "fail: other_work");
  });

  test("the stamp says nothing about a work whose preprint nobody linked", () => {
    const { verdict } = deriveSnapshotIdentity({ ids: ["doi:10.18653/v1/n19-1423"], titles: ["BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding"], authors: [] }, { text: `arXiv:1810.04805v2 [cs.CL] 24 May 2019\nBERT: Pre-training of Deep Bidirectional Transformers for Language Understanding\n${filler}`, pages: [] });
    assert.equal(verdict, "pass");
  });

  test("a short title stands in the text of many works, so it has to be the heading, next to its author", () => {
    const file = (text: string) => { const { verdict, reason } = deriveSnapshotIdentity({ ids: ["doi:10.1038/nature14539"], titles: ["Deep learning"], authors: [{ family: "LeCun", given: "Yann" }, { family: "Bengio", given: "Yoshua" }] }, { text, pages: [[0, Array.from(text).length]] }); return reason ?? verdict; };
    assert.equal(file(`REVIEW doi:10.1038/nature14539\nDeep learning\nYann LeCun1,2, Yoshua Bengio3 & Geoffrey Hinton4,5\nDeep learning allows computational models to learn.\n${filler}`), "pass");
    assert.equal(file(`ImageNet Classification with Deep Convolutional Neural Networks\nAlex Krizhevsky\nDeep learning (LeCun et al.) needs large data sets.\n${filler}`), "title_not_in_text");
    assert.equal(file(`A Survey of Methods\nAda Reader\n${filler}\nDeep Learning\nLeCun et al. introduced it.\n${filler}`), "title_not_in_text", "a heading on the second page");
  });

  test("a comment on the work, a reply to it or its erratum is another work", () => {
    const title = "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding";
    for (const before of ["Comment on “", "Reply to: ", "Erratum: ", "Corrigendum to ‘", "A review of the paper ", "Retraction notice to "]) assert.equal(check(`${before}${title}”\nAnn Critic\n${filler}`), "fail: other_work", before);
    for (const before of ["Review\n", "RETRACTED ARTICLE: ", "Commentary\n", "In response\n"]) assert.equal(check(`${before}${title}\nJacob Devlin\n${filler}`), "pass", before);
  });

  test("too little text, or a title nearly there, is not a verdict", () => {
    assert.equal(check("scanned page"), "inconclusive: title_not_in_text");
    assert.equal(check(`BERT Pre-training of Deep Bidirectional Transformers for Languag3 Understand1ng\n${filler}`), "inconclusive: title_not_in_text");
  });
});
