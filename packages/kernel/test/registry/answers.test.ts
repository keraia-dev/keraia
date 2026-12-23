// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Answers, Inquiry, type Question, isJournal, questionOf, readAnswer, requestFor } from "../../src/registry/index.ts";
import { forAll } from "../support/random.ts";
import { answer, sample, silent, told } from "../support/registry.ts";

const ALPHAFOLD = "10.1038/s41586-021-03819-2";
const WAKEFIELD = "10.1016/s0140-6736(97)11096-0";
const NOPE = "10.1038/this-doi-does-not-exist-xyz";
const text = (name: string) => new TextDecoder().decode(sample(name));

describe("questions", () => {
  test("property: the question is read back from the recorded URL", () => {
    const suffix = "abcz019./-_()<>;:,|&+#%?[]{}\"' é";
    forAll(400, (random) => {
      const doi = () => `10.${random.int(1000, 99999)}/a${Array.from({ length: random.int(1, 12) }, () => random.pick([...suffix].filter((c) => c !== " "))).join("")}`;
      const dois = () => Array.from({ length: random.int(1, 4) }, doi).filter((one, _, all) => all.length === 1 || !one.includes(","));
      const list = () => { const found = dois(); return found.length > 0 ? found : ["10.1000/x"]; };
      const words = () => Array.from({ length: random.int(1, 6) }, () => random.pick(["deep", "and", "не", "16x16", "l1"])).join(" ");
      const question = random.pick<() => Question>([
        () => ({ ask: "agency", dois: Array.from({ length: random.int(1, 4) }, doi) }),
        () => ({ ask: "csl", doi: doi() }),
        () => ({ ask: "dois", registry: random.pick(["crossref", "datacite"]), dois: list() }),
        () => ({ ask: "dois", registry: "openalex", dois: [doi()] }),
        () => ({ ask: "title", registry: random.pick(["crossref", "dblp", "openalex"]), words: words(), author: "vaswani" }),
        () => ({ ask: "title", registry: random.pick(["crossref", "dblp"]), words: words() }),
        () => ({ ask: "title", registry: random.pick(["openalex", "arxiv"]), words: random.pick(["Between 0.3 and 1 AU: You Shouldn't", "a+b&c=d?", "О числах (I) AND II"]) }),
        () => ({ ask: "openalex", id: `W${random.int(1, 1e9)}` }),
        () => ({ ask: "alias", doi: "10/gfgzf7" }),
        () => ({ ask: "venue", name: random.pick(["Phys. Rev. Lett.", "Mind & Language: a+b=c?", "Вестник (новая серия)"]) }),
        () => ({ ask: "arxiv", id: random.pick(["1706.03762", "hep-th/9711200"]), version: random.int(1, 12) }),
        () => ({ ask: "arxiv-history", id: random.pick(["1706.03762", "hep-th/9711200"]) }),
        () => ({ ask: "search", registry: random.pick(["openalex", "arxiv", "dblp", "crossref"]), query: random.pick(["dense retrieval", "a&b=c'd \"e\" 100%", "поиск"]), limit: random.int(1, 25) }),
        () => ({ ask: "search", registry: random.pick(["openalex", "arxiv", "crossref"]), query: "x", limit: 5, years: [2019, 2021] }),
      ])();
      const { registry, url, accept } = requestFor(question);
      assert.deepEqual(questionOf({ registry, fetch: { method: "GET", url: new URL(url).href, accept, at: "", redirects: [], cached: false, outcome: "undetermined", reason: "offline" } }), question);
    });
  });

  test("an answer to a question worded otherwise, or given by another host, is not accepted", () => {
    const { response, body } = told({ ask: "title", registry: "openalex", words: "Validation of the CHADS2 clinical prediction rule" }, sample("openalex-autocomplete.json"));
    assert.ok(readAnswer(response, body));
    const altered = (url: string) => readAnswer({ ...response, fetch: { ...response.fetch, url } }, body);
    assert.equal(altered(response.fetch.url.replace("&include_pulled=true", "")), undefined, "without this OpenAlex hides retracted works");
    assert.equal(altered(response.fetch.url.replace("api.openalex.org", "api.example.org")), undefined);
    assert.equal(readAnswer({ ...response, registry: "crossref" }, body), undefined);
  });
});

describe("silence is not absence", () => {
  const cases: [string, Question, Uint8Array | string, { status?: number; type?: string }][] = [
    ["Crossref, single record", { ask: "dois", registry: "crossref", dois: ["10.1000/a,b"] }, sample("crossref-work-404.txt"), { status: 404, type: "text/plain" }],
    ["Crossref, list", { ask: "dois", registry: "crossref", dois: [NOPE] }, sample("crossref-list-empty.json"), {}],
    ["DataCite, single record", { ask: "dois", registry: "datacite", dois: ["10.1000/a,b"] }, sample("datacite-doi-404.json"), { status: 404 }],
    ["OpenAlex, search", { ask: "title", registry: "openalex", words: "zzqxjv" }, sample("openalex-autocomplete-empty.json"), {}],
    ["OpenAlex, single record", { ask: "dois", registry: "openalex", dois: ["10.1000/a,b"] }, sample("openalex-work-404.json"), { status: 404 }],
    ["OpenAlex, by its own ID", { ask: "openalex", id: "W1" }, sample("openalex-work-404.json"), { status: 404 }],
    ["OpenAlex, journals", { ask: "venue", name: "zzqxjv" }, sample("openalex-autocomplete-empty.json"), {}],
    ["doi.org, another name of a DOI", { ask: "alias", doi: "10/zzzzzzz9" }, sample("handle-404.json"), { status: 404 }],
    ["DBLP, search", { ask: "title", registry: "dblp", words: "zzqxjv" }, sample("dblp-search-empty.json"), {}],
    ["arXiv, query", { ask: "arxiv", id: "2399.99999", version: 1 }, sample("arxiv-query-missing.xml"), { type: "application/atom+xml" }],
    ["arXiv, OAI-PMH", { ask: "arxiv-history", id: "2306.99999" }, sample("arxiv-oai-missing.xml"), { type: "text/xml" }],
  ];
  for (const [name, question, body, options] of cases) {
    test(`${name}: the registry's own "no" is an answer without works`, () => {
      const read = answer(question, body, options);
      assert.deepEqual([read.silence, read.works, read.complete], [undefined, [], true]);
    });
    test(`${name}: anything else is silence with a reason`, () => {
      for (const [junk, junkOptions] of [["<html>Making sure you're not a bot!</html>", {}], ["{}", {}], ["", {}], ["[]", {}], ["<a/>", {}], ["not here", { status: 404, type: "text/html" }], ["", { status: 410 }]] as const) assert.equal(answer(question, junk, junkOptions).silence, "registry_unavailable", junk);
      assert.equal(silent(question, "offline").silence, "offline");
      assert.equal(silent(question, "timeout").silence, "timeout");
      assert.equal(silent(question, "rate_limited").silence, "registry_unavailable");
      assert.equal(readAnswer(told(question, body, options).response, undefined)!.silence, "text_unavailable", "a hash without the body proves nothing");
      assert.equal(readAnswer(told(question, body, options).response, new Uint8Array([1]))!.silence, "text_unavailable", "another body is not the recorded one");
    });
  }

  test("where an agency describes its DOIs to nobody, waiting does not help, and the reason says so", () => {
    // ISTIC, the agency of Chinese journals, answers under an address without TLS; others hand on to the page of the publisher.
    for (const reason of ["blocked_url", "content_type"] as const) assert.equal(silent({ ask: "csl", doi: "10.3969/j.issn.1000-1441.2015.04.004" }, reason).silence, "no_independent_record");
    assert.equal(silent({ ask: "alias", doi: "10.1000/x" }, "blocked_url").silence, "registry_unavailable", "a login page in the way of all registries");
  });

  test("DBLP's old host answers 202 with a page for people; that is silence", () => {
    assert.equal(answer({ ask: "title", registry: "dblp", words: "bert" }, sample("dblp-old-host-bot-wall.html"), { status: 202, type: "text/html" }).silence, "registry_unavailable");
  });

  test("a 404 behind a redirect to another host is not the answer of the first host", () => {
    const redirects = [{ status: 302, url: "https://api.crossref.org/v1/works/x/transform" }];
    assert.equal(answer({ ask: "csl", doi: NOPE }, "<html>", { status: 404, type: "text/html", redirects }).silence, "registry_unavailable");
    assert.equal(answer({ ask: "csl", doi: NOPE }, "<html>", { status: 404, type: "text/html" }).silence, undefined);
  });

  test("what another host says after a redirect is not the word of the registry; only doi.org hands on by design", () => {
    const question: Question = { ask: "dois", registry: "crossref", dois: [NOPE] };
    assert.equal(answer(question, sample("crossref-list-empty.json"), { redirects: [{ status: 302, url: "https://login.example.org/works" }] }).silence, "registry_unavailable");
    assert.equal(answer(question, sample("crossref-list-empty.json"), { redirects: [{ status: 301, url: "https://api.crossref.org/v2/works" }] }).silence, undefined);
  });

  test("a list that is cut, or that holds other works than asked, says nothing about the DOIs missing in it", () => {
    const [here, gone] = ["10.1000/here", "10.1000/gone"];
    const lookup = (total: number, ...dois: string[]) => new Inquiry(new Answers([answer({ ask: "dois", registry: "crossref", dois: [here, gone] }, { status: "ok", "message-type": "work-list", message: { "total-results": total, items: dois.map((DOI) => ({ DOI, title: ["A Title"] })) } })])).doi("crossref", gone).state;
    assert.equal(lookup(1, here), "absent");
    assert.equal(lookup(3, here, here), "silent", "two records of one DOI took the place of the other");
    assert.equal(lookup(1, "10.1000/unasked"), "silent", "the filter was ignored");
  });

  test("property: which answer counts does not depend on the order in which they are read", () => {
    const question: Question = { ask: "dois", registry: "crossref", dois: [ALPHAFOLD] };
    const all = [answer(question, sample("crossref-list-batch-select.json")), answer(question, sample("crossref-list-empty.json")), answer({ ...question, dois: [ALPHAFOLD, NOPE] }, sample("crossref-list-empty.json")), silent(question)];
    const first = new Answers(all).get(question)!.response;
    forAll(40, (random) => assert.equal(new Answers(all.map((one) => ({ one, at: random.int(0, 1e6) })).sort((a, b) => a.at - b.at).map(({ one }) => one)).get(question)!.response, first));
  });

  test("an arXiv error entry is not a work", () => {
    assert.deepEqual(answer({ ask: "arxiv", id: "1706.03762", version: 1 }, sample("arxiv-query-bad-id.xml")).works, []);
  });
});

describe("records", () => {
  test("agencies of DOIs, and DOIs that do not exist", () => {
    const read = answer({ ask: "agency", dois: ["10.48550/arxiv.1706.03762", ALPHAFOLD, "10.9999/nope"] }, sample("doi-ra-batch.json"));
    assert.deepEqual([...read.agencies], [["10.48550/arxiv.1706.03762", "DataCite"], [ALPHAFOLD, "Crossref"], ["10.9999/nope", null]]);
  });

  test("doi.org: the DOI that another one stands for", () => {
    const read = (doi: string, name: string) => { const { names, complete, silence } = answer({ ask: "alias", doi }, sample(name)); return [names, complete, silence]; };
    assert.deepEqual(read("10/gfgzf7", "handle-alias.json"), [["10.5198/jtlu.2016.862"], true, undefined]);
    assert.deepEqual(read("10.1038/nature14539", "handle-no-alias.json"), [[], true, undefined]);
    assert.deepEqual(read("10/fn3bmr", "handle-alias.json"), [[], false, "registry_unavailable"], "of another DOI");
  });

  test("OpenAlex: the journals under a name are not always the journal of that name", () => {
    const { names } = answer({ ask: "venue", name: "World Health Organization" }, sample("openalex-sources.json"));
    assert.ok(names.includes("Bulletin of the World Health Organization"));
    assert.ok(!names.some((name) => isJournal(name, "World Health Organization")));
  });

  test("Crossref: identity, years, relations and notices", () => {
    const [alphafold, wakefield] = answer({ ask: "dois", registry: "crossref", dois: [ALPHAFOLD, WAKEFIELD, NOPE] }, sample("crossref-list-batch-select.json")).works;
    assert.deepEqual([alphafold!.ids, alphafold!.kind, alphafold!.titles, alphafold!.years, alphafold!.venues, alphafold!.notices], [[`doi:${ALPHAFOLD}`], "article", ["Highly accurate protein structure prediction with AlphaFold"], [2021], ["Nature"], []]);
    assert.deepEqual([alphafold!.authors.length, alphafold!.authors[0]], [34, { family: "Jumper", given: "John" }]);
    assert.deepEqual(wakefield!.notices, [
      { effect: "correction", type: "correction", date: "2004-03-06", doi: "10.1016/s0140-6736(04)15715-2", record: "17269" }, { effect: "retracted", type: "retraction", date: "2010-02-06", doi: "10.1016/s0140-6736(10)60175-4", record: "4036" }, { effect: "retracted", type: "title" },
    ]);
    const [chemrxiv] = answer({ ask: "dois", registry: "crossref", dois: ["10.26434/chemrxiv-2022-4brs3,"] }, sample("crossref-chemrxiv-preprint.json")).works;
    assert.equal(chemrxiv, undefined, "a record of another DOI does not answer the question");
  });

  test("Crossref: every spelling of a notice is known or said to be unknown", () => {
    const notices = (type: string) => answer({ ask: "dois", registry: "crossref", dois: ["10.1000/x"] }, { status: "ok", "message-type": "work-list", message: { items: [{ DOI: "10.1000/X", "updated-by": [{ type, DOI: "10.1000/n" }] }], "total-results": 1 } }).works[0]!.notices[0]!.effect;
    assert.deepEqual(["retraction", "retration", "retracion", "Retraction", "removal", "withdrawal", "partial_retraction", "expression_of_concern", "erratum", "corrigendum", "new_version", "reinstatement", "somethingelse"].map(notices),
      ["retracted", "retracted", "retracted", "retracted", "withdrawn", "withdrawn", "concern", "concern", "correction", "correction", "none", "reinstated", "unknown"]);
  });

  test("Crossref: a retraction that only the title shows, and a notice about another article", () => {
    // Elsevier filed the notice as an erratum, IEEE filed none, JAMA's own record is the notice.
    const dois = ["10.1016/j.avsg.2011.12.015", "10.1109/icams.2010.5553228", "10.1001/jama.2019.0167"];
    const works = answer({ ask: "dois", registry: "crossref", dois }, sample("crossref-list-retracted.json")).works;
    assert.deepEqual(works.map(({ ids, notices }) => [ids[0], notices.map(({ effect }) => effect)]).sort(), [["doi:10.1001/jama.2019.0167", []], ["doi:10.1016/j.avsg.2011.12.015", ["correction", "retracted"]], ["doi:10.1109/icams.2010.5553228", ["retracted"]]]);
    const about = (title: string, target: string) => answer({ ask: "dois", registry: "crossref", dois: ["10.1000/x"] }, { status: "ok", "message-type": "work-list", message: { "total-results": 1, items: [{ DOI: "10.1000/x", title: [title], "update-to": [{ DOI: target, type: "retraction" }] }] } }).works[0]!.notices.length;
    assert.deepEqual([about("Retracted: A Study", "10.1000/study"), about("Retracted: A Study", "10.1000/X")], [0, 1], "Hindawi titles its notices like that, IEEE lets the article update itself");
  });

  test("OpenAlex: pulled works, versions merged into one record", () => {
    const records = JSON.parse(text("openalex-list-batch.json")).results as object[];
    const notices = [ALPHAFOLD, WAKEFIELD, "10.48550/arxiv.2612.25107"].map((doi, i) => answer({ ask: "dois", registry: "openalex", dois: [doi] }, records[i]!).works[0]!.notices.map(({ effect }) => effect));
    assert.deepEqual(notices, [[], ["retracted", "retracted"], ["withdrawn"]]);
    assert.equal(answer({ ask: "dois", registry: "openalex", dois: [ALPHAFOLD] }, records[1]!).complete, false, "the record of another work says nothing");
    const merged = answer({ ask: "dois", registry: "openalex", dois: ["10.48550/arxiv.1810.04805"] }, { id: "https://openalex.org/W1", doi: "https://doi.org/10.18653/v1/n19-1423", ids: { arxiv: "https://arxiv.org/abs/1810.04805" }, display_name: "BERT", publication_year: 2019, is_retracted: false, is_pulled: false, primary_location: { version: "publishedVersion", source: { display_name: "NAACL" } } }).works[0]!;
    assert.deepEqual([merged.ids, merged.published], [["doi:10.18653/v1/n19-1423", "arxiv:1810.04805", "openalex:W1"], ["doi:10.18653/v1/n19-1423"]]);
  });

  test("OpenAlex: the free search names works, and their records tell the rest", () => {
    const { works, total, complete } = answer({ ask: "title", registry: "openalex", words: "validation of the chads2 clinical prediction rule to predict ischaemic stroke" }, sample("openalex-autocomplete.json"));
    assert.deepEqual([works.map(({ ids }) => ids), works.map(({ authors }) => authors), total, complete], [[["doi:10.1160/th11-02-0061", "openalex:W2147259924"], ["openalex:W7075606674"]], [[], []], 2, true]);
    const [record] = answer({ ask: "openalex", id: "W7075606674" }, { id: "https://openalex.org/W7075606674", display_name: "A Title", publication_year: 2011, authorships: [{ author: { display_name: "Claire Keogh" } }, { author: { display_name: "Wallace, Emma" } }] }).works;
    assert.deepEqual([record!.authors, record!.years], [[{ family: "Keogh", given: "Claire" }, { family: "Wallace", given: "Emma" }], [2011]]);
  });

  test("DataCite: a withdrawn preprint, its versions and its published form", () => {
    const question = (doi: string): Question => ({ ask: "dois", registry: "datacite", dois: [doi, "10.48550/arxiv.1"] });
    const withdrawn = answer(question("10.48550/arxiv.2612.25107"), { data: [JSON.parse(text("datacite-doi-withdrawn.json")).data], meta: { total: 1 } }).works[0]!;
    assert.deepEqual([withdrawn.ids, withdrawn.kind, withdrawn.latest, withdrawn.notices, withdrawn.authors], [["arxiv:2612.25107"], "preprint", 2, [{ effect: "withdrawn", type: "Withdrawn", date: "2026-12-16" }], [{ family: "Song", given: "Lei" }]]);
    const record = JSON.parse(text("datacite-doi-withdrawn.json")).data;
    record.attributes.dates.push({ date: "2026-12-20T00:00:00Z", dateType: "Submitted", dateInformation: "v3" });
    assert.deepEqual(answer(question("10.48550/arxiv.2612.25107"), { data: [record], meta: { total: 1 } }).works[0]!.notices, [], "a later version ends the withdrawal");
    record.attributes.relatedIdentifiers = [{ relationType: "IsVersionOf", relatedIdentifier: "10.1016/J.X", relatedIdentifierType: "DOI" }, { relationType: "Cites", relatedIdentifier: "10.1/y", relatedIdentifierType: "DOI" }];
    assert.deepEqual(answer(question("10.48550/arxiv.2612.25107"), { data: [record], meta: { total: 1 } }).works[0]!.published, ["doi:10.1016/j.x"]);
  });

  test("Crossref and DataCite: the single record of a DOI with a comma, which cannot stand in a list", () => {
    const doi = "10.1000/(a,b)";
    const read = [answer({ ask: "dois", registry: "crossref", dois: [doi] }, { status: "ok", "message-type": "work", message: { DOI: doi.toUpperCase(), type: "book-chapter", title: ["Commas"] } }), answer({ ask: "dois", registry: "datacite", dois: [doi] }, { data: { attributes: { doi, titles: [{ title: "Commas" }] } } })];
    assert.deepEqual(read.map(({ works, complete }) => [works.map(({ ids, titles }) => [ids, titles]), complete]), Array(2).fill([[[[`doi:${doi}`], ["Commas"]]], true]));
    assert.equal(read[0]!.works[0]!.kind, "chapter");
  });

  test("DataCite: works of other repositories than arXiv, with names in one piece", () => {
    const creators = [{ name: "Berger, Martin J." }, { name: "CERN", nameType: "Organizational" }, { familyName: "Zucker" }, {}];
    const [work] = answer({ ask: "dois", registry: "datacite", dois: ["10.5281/zenodo.1"] }, { data: [{ attributes: { doi: "10.5281/ZENODO.1", titles: [{ title: "Tables" }], creators, publicationYear: 2005, publisher: "Zenodo", types: { resourceTypeGeneral: "Dataset" }, relatedIdentifiers: [{ relationType: "IsVersionOf", relatedIdentifierType: "DOI", relatedIdentifier: "10.5281/zenodo.0" }] } }], meta: { total: 1 } }).works;
    assert.deepEqual([work!.authors, work!.authorsComplete, work!.published, work!.kind], [[{ family: "Berger", given: "Martin J." }, { literal: "CERN" }, { family: "Zucker" }], true, [], "other"], "the DOI for all versions of a file is no published form");
  });

  test("DBLP: a paper and its preprint, and a count beyond what was sent", () => {
    const read = answer({ ask: "title", registry: "dblp", words: "attention is all you need", author: "vaswani" }, sample("dblp-search-ok.json"));
    assert.deepEqual(read.works.map((work) => [work.ids, work.kind, work.years, work.venues]), [[["dblp:conf/nips/VaswaniSPUJGKP17"], "conference", [2017], ["NIPS"]], [["arxiv:1706.03762", "dblp:journals/corr/VaswaniSPUJGKP17"], "preprint", [2017], ["CoRR"]]]);
    assert.equal(read.complete, true);
    const cut = JSON.parse(text("dblp-search-ok.json"));
    cut.result.hits["@total"] = "121";
    assert.deepEqual([answer({ ask: "title", registry: "dblp", words: "attention" }, cut).complete, answer({ ask: "title", registry: "dblp", words: "attention" }, cut).total], [false, 121]);
  });

  test("DBLP cuts long lists of authors and says so with a name; Crossref often has the first author alone and says nothing", () => {
    const names = (count: number, ...more: string[]) => ({ author: [...Array.from({ length: count }, (_, i) => `Given Family${i}`), ...more].map((text) => ({ text })) });
    const dblp = (authors: object) => answer({ ask: "title", registry: "dblp", words: "x" }, { result: { hits: { "@total": "1", hit: [{ info: { title: "X.", authors, year: "2025", type: "Conference and Workshop Papers", key: "conf/x/y" } }] } } }).works[0]!;
    assert.deepEqual([dblp(names(20, "et al.")).authors.length, dblp(names(20, "et al.")).authorsComplete, dblp(names(1)).authorsComplete], [20, false, true]);
    const crossref = (count: number) => answer({ ask: "dois", registry: "crossref", dois: ["10.1000/x"] }, { status: "ok", "message-type": "work-list", message: { "total-results": 1, items: [{ DOI: "10.1000/x", author: Array.from({ length: count }, (_, i) => ({ family: `F${i}` })) }] } }).works[0]!.authorsComplete;
    assert.deepEqual([crossref(1), crossref(2)], [undefined, true]);
  });

  test("arXiv: one version, and the history with a withdrawal", () => {
    const [one] = answer({ ask: "arxiv", id: "1706.03762", version: 7 }, sample("arxiv-query-ok.xml"), { type: "application/atom+xml" }).works;
    assert.deepEqual([one!.ids, one!.titles, one!.authors.length, one!.years], [["arxiv:1706.03762"], ["Attention Is All You Need"], 8, [2017, 2023]]);
    const [history] = answer({ ask: "arxiv-history", id: "2612.25107" }, sample("arxiv-oai-raw-withdrawn.xml"), { type: "text/xml" }).works;
    assert.deepEqual([history!.latest, history!.notices[0]!.effect, history!.authors], [2, "withdrawn", [{ family: "Song", given: "Lei" }]]);
    const [clean] = answer({ ask: "arxiv-history", id: "1706.03762" }, sample("arxiv-oai-raw.xml"), { type: "text/xml" }).works;
    assert.deepEqual([clean!.latest, clean!.notices, clean!.authors.length], [7, [], 8]);
    assert.match(history!.notices[0]!.date!, /^2026-\d\d-\d\d$/, "the day on which it was withdrawn");
  });

  test("each registry has its own words for the kinds of works, and years that cannot be", () => {
    const list = (items: object[]) => ({ status: "ok", "message-type": "work-list", message: { "total-results": items.length, items } });
    const crossref = (item: object) => answer({ ask: "dois", registry: "crossref", dois: ["10.1000/x"] }, list([{ DOI: "10.1000/x", ...item }])).works[0]!;
    const datacite = (attributes: object) => answer({ ask: "dois", registry: "datacite", dois: ["10.1000/x"] }, { data: [{ attributes: { doi: "10.1000/x", ...attributes } }], meta: { total: 1 } }).works[0]!;
    const openalex = (record: object) => answer({ ask: "dois", registry: "openalex", dois: ["10.1000/x"] }, { results: [{ id: "https://openalex.org/W1", doi: "https://doi.org/10.1000/x", ...record }], meta: { count: 1 } }).works[0]!;
    const dblp = (info: object) => answer({ ask: "title", registry: "dblp", words: "x" }, { result: { hits: { "@total": "1", hit: [{ info: { title: "X.", ...info } }] } } }).works[0]!;
    const kinds: [string, (type: string) => string, string[]][] = [
      ["article", (type) => crossref({ type }).kind, ["journal-article"]], ["conference", (type) => crossref({ type }).kind, ["proceedings-article"]], ["preprint", (type) => crossref({ type }).kind, ["posted-content"]],
      ["book", (type) => crossref({ type }).kind, ["book", "monograph", "edited-book", "reference-book", "book-set"]], ["chapter", (type) => crossref({ type }).kind, ["book-chapter", "book-section", "book-part", "reference-entry"]],
      ["thesis", (type) => crossref({ type }).kind, ["dissertation"]], ["report", (type) => crossref({ type }).kind, ["report", "report-component", "standard"]], ["other", (type) => crossref({ type }).kind, ["dataset", "peer-review", "constructor"]],
      ...Object.entries({ Preprint: "preprint", JournalArticle: "article", ConferencePaper: "conference", Book: "book", BookChapter: "chapter", Dissertation: "thesis", Report: "report", Software: "other" }).map(([type, kind]): [string, (type: string) => string, string[]] => [kind, (resourceTypeGeneral) => datacite({ types: { resourceTypeGeneral } }).kind, [type]]),
      ["article", (type) => openalex({ type }).kind, ["article", "review", "letter", "editorial", "data-paper", "book-review"]], ["chapter", (type) => openalex({ type }).kind, ["book-chapter", "reference-entry"]], ["report", (type) => openalex({ type }).kind, ["report", "standard"]],
      ...["preprint", "book"].map((kind): [string, (type: string) => string, string[]] => [kind, (type) => openalex({ type }).kind, [kind]]), ["conference", (type) => openalex({ type }).kind, ["conference-paper", "conference-abstract"]], ["thesis", (type) => openalex({ type }).kind, ["dissertation"]],
      ["article", (type) => dblp({ type }).kind, ["Journal Articles"]], ["conference", (type) => dblp({ type }).kind, ["Conference and Workshop Papers"]], ["preprint", (type) => dblp({ type }).kind, ["Informal and Other Publications"]],
      ["book", (type) => dblp({ type }).kind, ["Books and Theses"]], ["chapter", (type) => dblp({ type }).kind, ["Parts in Books or Collections", "Reference Works"]], ["thesis", (key) => dblp({ type: "Books and Theses", key }).kind, ["phd/x/Doe20", "ms/Roe21"]],
    ];
    for (const [kind, read, types] of kinds) for (const type of types) assert.equal(read(type), kind, type);
    assert.deepEqual([0, 99, 9999, "0001-01-01", null].map((publicationYear) => datacite({ publicationYear }).years), Array(5).fill([]));
    const meeting = (name: string) => crossref({ issued: { "date-parts": [[2004]] }, "container-title": [name] }).years;
    assert.deepEqual(["Proceedings of the 1998 Conference on Odd Things", "2003 Conference on Odd Things", "Report 120051 on Odd Things"].map(meeting), [[1998, 2004], [2003, 2004], [2004]], "a meeting's own year stands in its name");
  });

  test("CSL-JSON by content negotiation belongs to the DOI that was asked", () => {
    const type = "application/vnd.citationstyles.csl+json";
    const read = answer({ ask: "csl", doi: ALPHAFOLD }, sample("doi-csl-crossref.json"), { type, redirects: [{ status: 302, url: "https://api.crossref.org/v1/works/x/transform" }] });
    assert.deepEqual([read.csl!.type, read.csl!.title, read.csl!["container-title"], read.csl!.issued], ["article-journal", "Highly accurate protein structure prediction with AlphaFold", "Nature", { "date-parts": [[2021, 7, 15]] }]);
    assert.ok(!JSON.stringify(read.csl).includes("abstract"));
    assert.deepEqual(answer({ ask: "csl", doi: "10.48550/arxiv.1706.03762" }, sample("doi-csl-datacite.json"), { type }).works[0]!.ids, ["arxiv:1706.03762"]);
    assert.equal(answer({ ask: "csl", doi: "10.1/other" }, sample("doi-csl-crossref.json"), { type }).silence, "registry_unavailable");
  });

  test("ten hits with the whole title can hide an eleventh, and then Crossref has not said everything", () => {
    const question = { ask: "title", registry: "crossref", words: "highly accurate protein structure" } as const;
    const hits = (...titles: string[]) => answer(question, { status: "ok", "message-type": "work-list", message: { "total-results": 4502797, items: titles.map((title, i) => ({ DOI: `10.1000/${i}`, title: [title] })) } }).complete;
    assert.equal(hits("Recommendation of Highly accurate protein structure", "Highly Accurate Protein Structure: a comment"), false);
    assert.equal(hits("Recommendation of Highly accurate protein structure", "Accurate structure"), true);
  });
});
