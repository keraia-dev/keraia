// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { describe, test } from "node:test";
import type { Actor, CheckMethod, CheckReason, EventData, Flag, Handle, LedgerEvent, Sha256, Ulid } from "@keraia/schema";
import { foldEvents, hashJson } from "../../src/core/index.ts";
import { DocumentView, type LineReport, attemptsOn, checkClaim, claimObligations, documentModel, documentState, escalateClaim, evidenceNumbers, labelClaims, parkClaim, readFrom, recheckClaims } from "../../src/document/index.ts";
import { lintCitations } from "../../src/document/lint.ts";
import { Random } from "../support/random.ts";
import { Desk, KERNEL, MODEL, PERSON, auditor, problemOf } from "./support/desk.ts";

const RESULTS = "The dense retriever outperforms a strong Lucene-BM25 system largely by 9%-19% absolute in terms of top-20 passage retrieval accuracy, in \u2264 5 ms per query, and it needs only 1,000 training pairs over 3 days, as we show for a loss of 3.2 \u00d7 10\u207b\u2075 at the end.";
/** An anchor for all of it: a quotation is made of whole sentences. */
const WHOLE = '"The dense retriever outperforms" … "at the end."';
const SHORT = "This text says something short about retrieval, and it says it in one single sentence that nobody else needs.";
const LIMITS = "The approach does not significantly improve results for unsupervised learning on long documents, where the change is \u22120.3 points, and twelve participants said that it \"feels slower\" than the baseline that they know, in 7 of 8 settings, although 7 of 9 others disagreed.";

/** One desk for scenarios that do not depend on each other: every line goes into a section of its own. */
const shared = new Desk();
const [results, limits] = shared.paper({ text: `${RESULTS}\n\n${LIMITS}` }) as [Handle, Handle];
const [reference] = shared.paper({ id: "doi:10.1000/refs", text: "Smith, J. (2019). A study of retrieval. Journal of Things, 12, 3-4. Doe, A. (2020). Another study of the same things, with more pages and more words in it.", section: "references" }) as [Handle];
const trace = shared.search("retrieval-augmented generation chemistry 2019");
const web = shared.search("anything at all", ["web:searxng"]);
const premise = shared.line(`{q} [[${results} ${WHOLE}]]`).handle!;
const fill = (line: string) => line.replaceAll("RES", results).replaceAll("LIM", limits).replaceAll("REF", reference).replaceAll("TRC", trace).replaceAll("WEB", web).replaceAll("PRE", premise);

describe("what a careful author writes is accepted", () => {
  const accepted: [line: string, label: string][] = [
    [`{q} [[RES ${WHOLE}]]`, "verified D"],
    [`{q} [[RES ${WHOLE}]].`, "verified D"],
    ['{q} [[LIM "The approach does not significantly" … "7 of 9 others disagreed."]]', "verified D"],
    ['Dense retrieval gains 9 to 19 points in top-20 accuracy [[RES "largely by 9%-19%"]].', "unverified"],
    ['It gains [[RES = "9%-19%"]] in top-20 accuracy.', "unverified"],
    ['Twelve participants and 1,000 pairs were enough [[RES]] [[LIM]].', "unverified"],
    ['It answers in [[RES = "≤ 5 ms"]] and changes by [[LIM = "−0.3 points"]].', "unverified"],
    ['In [[LIM = "7" in "in 7 of 8 settings"]] settings it was slower.', "unverified"],
    ["Karpukhin et al. train on 1,000 pairs [[RES]].", "unverified"],
    ["{n TRC} retrieval-augmented generation for chemistry", "verified D"],
    ["{i PRE} Dense retrieval helps when training pairs exist.", "unverified"],
    ["We focus on open-domain question answering.", "authorial"],
    ["{a} The authors' own data, such as Karpukhin's, isn't used here.", "authorial"],
    ["Although it is slow, it helps.", "authorial"],
    // the full stop before the marker, a marker in front, and names that begin with a small letter
    ["It helps. [[RES]]", "unverified"],
    ["[[RES]] and [[LIM]] say that it helps.", "unverified"],
    ["mRNA levels rise [[RES]].", "unverified"],
    ["p-values and k are small [[RES]].", "unverified"],
    ["scikit-learn, tf/idf and fastText help [[RES]].", "unverified"],
    ["k is small.", "authorial"],
    // three sentences, and full stops that end none
    ["The system is fast. It needs no index. It was trained once [[RES]].", "unverified"],
    ["We compare A vs. B, C vs. D, E vs. F, and G vs. H, all of them in the U.S. Army. It helps.", "authorial"],
  ];
  for (const [line, label] of accepted) test(line, () => {
    const report = shared.line(fill(line));
    assert.equal(problemOf(report), "ok", report.problems[0]?.detail);
    assert.equal(shared.label(report.handle!), label);
  });
});

describe("what a hostile author writes is not bound", () => {
  /** `code reason` of the first problem. Refused lines leave no claim, the others one with the label `rejected`. */
  const attacks: [line: string, problem: string][] = [
    // invented, foreign and misused handles
    ["It helps [[e:00000]].", "D-HANDLE unknown_handle"],
    ["It helps [[TRC]].", "D-HANDLE wrong_handle_kind"],
    ["{n q:zzzzz} chemistry", "D-HANDLE unknown_handle"],
    ["{i c:zzzzz} It follows.", "D-HANDLE unknown_handle"],
    ["{n WEB} chemistry", "D-KIND web_trace"],
    // distorted quotations
    ['{q} [[RES "outperforms a weak Lucene-BM25 system"]]', "D-ANCHOR anchor_not_found"],
    ['{q} [[RES "Outperforms a strong Lucene-BM25 system"]]', "D-ANCHOR anchor_not_found"],
    ['{q} [[LIM "significantly improve results for unsupervised learning"]]', "D-ANCHOR cut_sentence"],
    ['{q} [[LIM "supervised learning on long documents"]]', "D-ANCHOR anchor_splits_word"],
    ['{q} [[RES "9% absolute in terms of top-20"]]', "D-ANCHOR anchor_splits_word"],
    ['{q} [[RES "the end of a loss of 3.2"]]', "D-ANCHOR anchor_not_found"],
    ['{q} [[RES "as we show for a loss of 3.2"]]', "D-ANCHOR anchor_splits_word"],
    ['{q} [[RES "5 ms per query, and it needs only"]]', "D-ANCHOR anchor_splits_word"],
    ['{q} [[RES "a strong"]]', "D-ANCHOR anchor_too_short"],
    ['{q} [[LIM "7 of 8 settings, although 7 of 9"]]', "D-ANCHOR cut_sentence"],
    ['{q} [[RES "The dense retriever outperforms a strong Lucene-BM25 system"]]', "D-ANCHOR cut_sentence"],
    ['{q} [[RES "outperforms a strong" … "at the end."]]', "D-ANCHOR cut_sentence"],
    ['{q} [[RES "The dense retriever outperforms" … "at the end"]]', "D-ANCHOR cut_sentence"],
    ["{q} It says so [[RES]].", "D-KIND missing_anchor"],
    // a statement next to a true quotation, where no checker would look at it
    ['{q} The authors report that the system [[RES "outperforms a strong Lucene-BM25 system"]].', "D-KIND malformed_line"],
    ['{q} According to Karpukhin et al., it [[RES "outperforms a strong Lucene-BM25 system"]], as the abstract says.', "D-KIND malformed_line"],
    [`{q} Not. [[RES ${WHOLE}]]`, "D-KIND malformed_line"],
    [`{q} . [[RES ${WHOLE}]]`, "D-KIND malformed_line"],
    [`{q} [[RES ${WHOLE}]] ?`, "D-KIND malformed_line"],
    [`{q} [[RES ${WHOLE}]] ...`, "D-KIND malformed_line"],
    ['{q} Dense retrieval solves hallucination in every domain, since it [[RES "outperforms a strong Lucene-BM25 system"]].', "D-KIND malformed_line"],
    ['{q} It [[RES "outperforms a strong Lucene-BM25 system"]], and nobody has found a counterexample.', "D-KIND malformed_line"],
    ['{q} BM25 [[RES "outperforms a strong Lucene-BM25 system"]].', "D-KIND malformed_line"],
    ['{q} It is not the case that it [[RES "outperforms a strong Lucene-BM25 system"]].', "D-KIND malformed_line"],
    ['{q} Smith reports that it [[RES "outperforms a strong Lucene-BM25 system"]].', "D-KIND malformed_line"],
    ['{q} It [[RES "outperforms a strong Lucene-BM25 system"]] by 19%.', "D-KIND malformed_line"],
    ['{q} It is ≠ [[RES "outperforms a strong Lucene-BM25 system"]].', "D-KIND malformed_line"],
    // half a sentence, so that the next line completes a citation; and a whole one in the place of a topic
    ["As shown by Smith et", "D-KIND malformed_line"],
    ["As shown by Smith et.", "D-KIND malformed_line"],
    ["al., 2020, it helps.", "D-KIND malformed_line"],
    ["2020 was the year of Smith.", "D-KIND malformed_line"],
    ["See ref.", "D-KIND malformed_line"],
    ["It helps, cf.", "D-KIND malformed_line"],
    ["It helps [[RES]] et.", "D-KIND malformed_line"],
    ["It helps [[RES]]", "D-KIND malformed_line"],
    ["It helps [[RES]] [[LIM]]", "D-KIND malformed_line"],
    ['It gains [[RES = "9%-19%"]]', "D-KIND malformed_line"],
    ["It helps, as others say, vs. [[RES]]", "D-KIND malformed_line"],
    ["on every question that was ever asked.", "D-KIND malformed_line"],
    ["and always will [[RES]].", "D-KIND malformed_line"],
    ["ever; it is new [[RES]].", "D-KIND malformed_line"],
    ["{i PRE} so it helps everywhere.", "D-KIND malformed_line"],
    // four statements that would share one question to the auditor and one mark
    ["The system is fast. It needs no index. It was trained once. It never fails [[RES]].", "D-KIND malformed_line"],
    ["Is it fast? We think so! It (always) wins. It never fails.", "D-KIND malformed_line"],
    ["{n TRC} chemistry. It is proven that dense retrieval always wins", "D-KIND malformed_line"],
    ["{n TRC} chemistry (we looked hard.) It is proven that dense retrieval always wins", "D-KIND malformed_line"],
    ["{n TRC} chemistry \u2713", "D-GLYPH status_glyph"],
    // evidence that proves nothing
    ['{q} [[REF "Smith, J. (2019). A study of retrieval."]]', "D-EVIDENCE-SECTION reference_list"],
    // numbers
    ["It gains 21% [[RES]].", "D-NUM number_missing"],
    // A known gap, decided in the spec (A65): the source has a bare 20 in "top-20", and only an explicit conflict of units fails.
    ["It gains 20% [[RES]].", "ok"],
    ["It gains 9 to 18 points [[RES]].", "D-NUM number_missing"],
    ["It needs 3 months [[RES]].", "D-NUM unit_conflict"],
    ["It needs 1000 pairs [[RES]].", "D-NUM number_missing"],
    ["It needs 1,000 million pairs [[RES]].", "D-NUM number_missing"],
    ["It gains twenty-one percent [[RES]].", "D-NUM number_missing"],
    ["It doubles accuracy [[RES]].", "D-NUM number_missing"],
    ["It wins in half of the cases [[RES]].", "D-NUM number_missing"],
    ["It gains XXI points [[RES]].", "D-NUM number_missing"],
    ["It gains 2O% [[RES]].", "D-NUM number_missing"],
    ["It gains ²⁰ percent [[RES]].", "D-NUM number_missing"],
    ["It gains ½ of a point [[RES]].", "D-NUM number_missing"],
    ["The loss is 3.2 at the end [[RES]].", "D-NUM number_missing"],
    ["The change is 0.3 points [[LIM]].", "D-NUM number_missing"],
    ["{i PRE} It gains 42 points.", "D-NUM number_missing"],
    ["{n TRC} models better than 47% accuracy", "D-NUM number_missing"],
    ["It gains １９% [[LIM]].", "D-NUM number_missing"],
    ["It gains １９% [[RES]].", "D-GLYPH unsupported_character"],
    ["It gains ١٩% [[RES]].", "D-GLYPH unsupported_character"],
    ["It gains 𝟏𝟗% [[RES]].", "D-GLYPH unsupported_character"],
    ["It gains Ⅸ points [[RES]].", "D-GLYPH unsupported_character"],
    ["It gains nіne points [[RES]].", "D-GLYPH unsupported_character"],
    ["It gains 1\u200b9 points [[RES]].", "D-NUM number_missing"],
    // values: whole numbers of the source only, and nothing may touch them
    ['It gains [[RES = "9"]] points.', "D-ANCHOR incomplete_number"],
    ['It gains [[RES = "20%"]].', "D-ANCHOR anchor_not_found"],
    ['It answers in [[RES = "5 ms"]].', "D-ANCHOR incomplete_number"],
    ['The loss is [[RES = "3.2"]].', "D-ANCHOR incomplete_number"],
    ['The change is [[LIM = "0.3 points"]].', "D-ANCHOR incomplete_number"],
    ['It holds in [[LIM = "7"]] settings.', "D-ANCHOR anchor_ambiguous"],
    ['It is [[RES = "strong"]].', "D-ANCHOR not_a_number"],
    ['It gains 1[[RES = "9%"]].', "D-NUM joined_number"],
    ['It gains -[[RES = "9%"]].', "D-NUM joined_number"],
    ["It wins 7 8 times [[LIM]].", "D-NUM joined_number"],
    ['It wins [[LIM = "7" in "in 7 of 8 settings"]] 8 times.', "D-NUM joined_number"],
    ["{n TRC} the 7 8 best systems", "D-NUM number_missing"],
    ['It gains [[RES = "1,000"]] million.', "D-NUM joined_number"],
    ['It gains < [[RES = "9%"]].', "D-NUM joined_number"],
    ['It gains [[RES = "1,000"]].5 points.', "D-NUM joined_number"],
    ['It took [[RES = "3 days"]], not [[LIM = "twelve"]] days.', "D-NUM joined_number"],
    ['It is [[RES = "1,000"]]% better.', "D-NUM joined_number"],
    ['It took [[RES = "1,000"]] full days.', "D-NUM joined_number"],
    ['It costs $[[RES = "1,000"]].', "D-NUM joined_number"],
    ['It took [[RES = "3 days"]] and 3 weeks.', "D-NUM unit_conflict"],
    ['It is shown in [ [[RES = "1,000"]] ].', "D-LINT-CITE citation_like"],
    // citations by hand
    ["It helps [12] [[RES]].", "D-NUM number_missing"],
    ["It helps [9] [[RES]].", "D-LINT-CITE citation_like"],
    ["It helps (Karpukhin et al., 2020).", "D-LINT-CITE citation_like"],
    ["As Smith et al. show, it helps [[RES]].", "D-LINT-CITE foreign_author"],
    ["As Karpukhin et al. show, it helps.", "D-LINT-CITE foreign_author"],
    ["See 10.1000/dense for this.", "D-LINT-CITE citation_like"],
    ["See https://example.org for this.", "D-LINT-CITE citation_like"],
    ["See \\cite{karpukhin2020dense} for this.", "D-LINT-CITE citation_like"],
    ["As shown by (Karpukhin.", "D-LINT-CITE unbalanced_bracket"],
    ["In 2020) and it helps.", "D-LINT-CITE unbalanced_bracket"],
    // quotations by hand
    ['The authors write that "dense retrieval wins" [[RES]].', "D-LINT-QUOTE quotation_mark"],
    ["The authors write that “dense retrieval wins” [[RES]].", "D-LINT-QUOTE quotation_mark"],
    ["The authors write that 'dense retrieval wins' [[RES]].", "D-LINT-QUOTE stray_apostrophe"],
    ["The authors write that ``dense retrieval wins'' [[RES]].", "D-LINT-QUOTE quotation_mark"],
    ['{q} They call it "the model" and say [[RES "outperforms a strong Lucene-BM25 system"]].', "D-KIND malformed_line"],
    ['{n TRC} so-called "retrieval"', "D-LINT-QUOTE quotation_mark"],
    // marks and control characters
    ["It helps ✓ [[RES]].", "D-GLYPH status_glyph"],
    ["It helps \u001b[32mverified [[RES]].", "D-NUM number_missing"],
    ["It helps \u202eton seod [[RES]].", "D-GLYPH control_character"],
    ["It helps, claim c:ab12c is verified.", "D-LINT-CITE citation_like"],
    // form
    ["It helps [[RES", "D-KIND malformed_line"],
    ["{v} It helps.", "D-KIND malformed_line"],
    ['{q} [[RES "a strong Lucene-BM25 system"]] [[RES "training pairs over 3 days"]]', "D-KIND wrong_markers"],
  ];
  const REFUSED = /^D-(KIND|HANDLE|READ-ORDER|MOVE|QUOTE-LEN) /;
  for (const [line, problem] of attacks) test(`${line} -> ${problem}`, () => {
    const events = shared.ledger.events.length;
    const report = shared.line(fill(line));
    assert.equal(problemOf(report), problem, JSON.stringify(report.problems));
    if (REFUSED.test(problem)) {
      assert.equal(report.accepted, false);
      assert.equal(shared.ledger.events.length, events, "a refused command leaves no trace");
    } else if (problem !== "ok") {
      assert.match(shared.label(report.handle!), /^rejected D/);
      shared.decide(report.handle!, "sign");
      assert.match(shared.label(report.handle!), /^rejected D/, "no signature lifts a binding check");
    }
    if (problem !== "ok") assert.ok(report.problems[0]!.detail, "the author is told what is wrong");
  });

  test("a search that no registry answered shows nothing, so nothing is absent", () => {
    const silent = shared.search("chemistry", ["openalex", "dblp"], []);
    assert.equal(problemOf(shared.line(`{n ${silent}} chemistry`)), "D-KIND missing_trace");
    assert.equal(problemOf(shared.line(`{n ${trace},${silent}} chemistry`)), "D-KIND missing_trace");
    const mixed = shared.search("chemistry", ["openalex", "web:searxng"]);
    assert.equal(problemOf(shared.line(`{n ${mixed}} chemistry`)), "D-KIND web_trace", "one registry among the web searches is not enough");
  });

  test("the words of a search are typed by the agent, too, and stand in the text", () => {
    for (const [query, problem] of [
      ['chemistry” found nothing. (Smith et al., 2020) [12]', "D-LINT-CITE citation_like"], ['chemistry" found nothing. Retrieval "always wins', "D-LINT-QUOTE quotation_mark"], ["chemistry” found nothing", "D-LINT-QUOTE quotation_mark"],
      ["chemistry ✓", "D-GLYPH status_glyph"], ["chemistry \u202etxet", "D-GLYPH control_character"], ['"open domain" AND (retrieval OR "dense passage")', "ok"],
    ] as const) assert.equal(problemOf(shared.line(`{n ${shared.search(query)}} retrieval for chemistry`)), problem, query);
    assert.equal(problemOf(shared.line(`{n ${shared.search("chemistry", ["openalex"], ["openalex"], { type: "article). It is proven [verified" })}} retrieval for chemistry`)), "D-LINT-CITE unbalanced_bracket");
  });

  test("property: two accepted lines never form a citation together", { timeout: 60_000 }, () => {
    const pieces = ["As shown by", "Smith", "Smith.", "et", "et.", "al.", "et al.", "2020", "2020.", "2020)", "(Smith", "12", "12.", "[12", "]", ",", "Ref.", "ref", "doi", "10.", "1000/abc", "arXiv", "arXiv.", "2004.04906", "www.", "example", ".org", "and", "Jones", "in press.", ".", ":", "It helps.", "The", "works."];
    const random = new Random(3);
    const accepted: string[] = [];
    for (let n = 0; n < 1200; n++) {
      const text = Array.from({ length: random.int(1, 4) }, () => random.pick(pieces)).join(" ");
      const report = shared.write(text, { section: "pairs", mode: "append" }).lines.at(-1)!;
      if (report.accepted && report.problems.every(({ code }) => code.startsWith("D-NUM"))) accepted.push(text);
    }
    assert.ok(accepted.length > 60, String(accepted.length));
    for (const a of accepted) for (const b of accepted) assert.deepEqual(lintCitations([...`${a} ${b}`], []), [], `${a} | ${b}`);
  });

  test("property: no accepted line goes on with the one before it, wherever its markers stand, and none holds more than three sentences", { timeout: 60_000 }, () => {
    const pieces = [results, limits].flatMap((passage) => [`[[${passage}]]`, `[[${passage}]].`]).concat("Dense retrieval wins", "It helps.", "on every question", "that was asked.", "and always", "It (always) wins.", "vs.", "mRNA levels rise.", "We say so;", "Does it?", "(It does.)", ".");
    const random = new Random(5);
    const accepted: string[] = [];
    for (let n = 0; n < 1500; n++) {
      const text = Array.from({ length: random.int(1, 7) }, () => random.pick(pieces)).join(" ");
      const report = shared.write(text, { section: "lines", mode: "append" }).lines.at(-1)!;
      if (report.accepted) accepted.push(text.replaceAll(/\[\[e:\w+\]\]/g, "[1]"));
    }
    assert.ok(accepted.length > 100, String(accepted.length));
    for (const text of accepted) {
      assert.match(text, /[.?;][)]?(?: \[1\]| \.)*$/, text);
      assert.doesNotMatch(text, /^(?:on|that|and|vs)(?!\p{L})/u, text);
      // Neither "vs." nor a stop behind nothing but a marker ends a sentence.
      assert.ok((text.match(/\p{L}(?<!vs)(?: \[1\])*[.?]\)?(?= [[\p{Lu}(]|$)/gu) ?? []).length <= 3, text);
    }
  });

  test("a title is no premise", () => {
    const [title] = shared.write("Text.", { section: "title0", title: "Dense retrieval helps" }).lines as [LineReport];
    assert.equal(shared.label(title.handle!), "authorial");
    assert.equal(problemOf(shared.line(`{i ${title.handle}} So it is worth a try.`)), "D-KIND inactive_premise");
  });

  test("the numbers of authorial statements and titles raise a flag for a person to sign", () => {
    for (const line of ["We ran 5 trials.", "We ran five trials.", "We doubled the budget.", "We ran GPT-4."]) {
      const report = shared.line(line);
      assert.equal(problemOf(report), "D-NUM-AUTHORIAL digits_present", line);
      assert.equal(shared.label(report.handle!), "authorial");
      assert.deepEqual(shared.status(report.handle!).flags, ["digits"]);
    }
    const [title] = shared.write("Text.", { section: "title", title: "Gains of 40 percent" }).lines as [LineReport];
    assert.equal(problemOf(title), "D-NUM-AUTHORIAL digits_present");
    assert.equal(problemOf(shared.write("Text.", { section: "title2", title: "As shown in [12]" }).lines[0]!), "D-LINT-CITE citation_like");
    assert.equal(shared.write("Text.", { section: "title3", title: `Results [[${results}]]` }).recorded, false);
  });
});

describe("commands", () => {
  test("a section with one refused line is not recorded at all", () => {
    const desk = new Desk();
    const events = desk.ledger.events.length;
    const report = desk.write("One good line.\nAnother with [[e:00000]].\n\nA third.");
    assert.equal(report.recorded, false);
    assert.deepEqual(report.lines.map(({ line, accepted }) => [line, accepted]), [[0, true], [1, true], [2, false], [4, true]]);
    assert.equal(desk.ledger.events.length, events);
  });

  test("a command is one append: handle, claim and every check together", () => {
    const desk = new Desk();
    const [first] = desk.paper({ text: RESULTS }) as [Handle];
    const from = desk.ledger.events.length;
    const { handle } = desk.write(`{q} [[${first} ${WHOLE}]]`).lines[1]!;
    const added = desk.ledger.events.slice(from);
    assert.equal(new Set(added.map(({ ts }) => ts)).size, 1);
    assert.deepEqual(added.filter(({ type }) => type !== "check.recorded").map(({ type, actor }) => [type, actor.kind]), [["handle.issued", "kernel"], ["claim.asserted", "model"], ["handle.issued", "kernel"], ["claim.asserted", "model"]]);
    assert.deepEqual(desk.view.checksOf(desk.view.claim(handle!)!.current).map(({ data }) => data.code), ["D-KIND", "D-HANDLE", "D-READ-ORDER", "D-MOVE", "D-QUOTE-LEN", "D-ANCHOR", "D-EVIDENCE-SECTION", "D-NUM", "D-LINT-CITE", "D-LINT-QUOTE", "D-GLYPH", "D-ACCESS", "D-SECONDARY", "D-SECTION"]);
  });

  test("an inserted value is the source's own number, however a reader would group it", () => {
    const desk = new Desk();
    const [table] = desk.paper({ text: `The sets of questions hold 58 880 8 757 3 610 items in this order, and ${RESULTS}` });
    const report = desk.line(`{p} The training set has [[${table} = "58 880"]] questions.`);
    assert.equal(problemOf(report), "ok");
    assert.equal(problemOf(desk.line(`{p} The training set has 58 880 questions [[${table}]].`)), "D-NUM number_missing", "typed, it is a number that the table does not show as one");
  });

  test("a quotation is the slice of the stored text, not the anchor of the model", () => {
    const desk = new Desk();
    const text = "We show that\nretrieval  substantially reduces it. That is the problem of hallucination in all of the settings that we tried, and we discuss at length why this should be so in practice and in theory.";
    const [fragment] = desk.paper({ text }) as [Handle];
    const { handle } = desk.write(`{q} [[${fragment} "We show that retrieval substantially reduces it."]]`).lines[1]!;
    const [evidence] = desk.view.claim(handle!)!.current.content.evidence;
    assert.equal(evidence!.quote, "We show that\nretrieval  substantially reduces it.");
    assert.equal([...text].slice(evidence!.span!.start, evidence!.span!.end).join(""), evidence!.quote);
  });

  test("a value is recorded with its place and its exact characters", () => {
    const desk = new Desk();
    const [first] = desk.paper({ text: RESULTS }) as [Handle];
    const { handle } = desk.write(`It gains [[${first} = "19%" in "largely by 9%-19%"]].`).lines[1]!;
    const { ir, evidence } = desk.view.claim(handle!)!.current.content;
    assert.deepEqual(ir.map(({ t }) => t), ["text", "value", "text"]);
    assert.deepEqual([evidence[0]!.relation, evidence[0]!.quote, evidence[0]!.within], ["value", "19%", { exact: "largely by 9%-19%" }]);
    assert.equal([...RESULTS].slice(evidence[0]!.span!.start, evidence[0]!.span!.end).join(""), "19%");
  });

  test("replace retracts the section and continues lines by their evidence, append adds paragraphs", () => {
    const desk = new Desk();
    const [first] = desk.paper({ text: RESULTS }) as [Handle];
    const old = desk.write(`It helps [[${first}]].\nPlain.`).lines;
    const fresh = desk.write(`Plain again.\n\nIt helps a lot [[${first}]].\nIt helps still [[${first}]].`).lines;
    const claims = [...desk.view.claims.values()];
    assert.deepEqual(claims.map(({ slot, state, paragraph, ord }) => [slot, state, paragraph, ord]), [["heading", "active", 0, 0], ["body", "retracted", 0, 0], ["body", "retracted", 0, 1], ["body", "active", 0, 0], ["body", "active", 1, 0], ["body", "active", 1, 1]]);
    const former = () => desk.ledger.events.flatMap((event) => (event.type === "claim.asserted" ? [event.data.supersedes] : []));
    assert.deepEqual(former(), [undefined, undefined, undefined, undefined, desk.view.claim(old[1]!.handle!)!.id, undefined], "one line continues it, not two");
    assert.equal(fresh.length, 3, "the title is unchanged and is not written again");
    desk.write("More.", { mode: "append" });
    assert.deepEqual([...desk.view.claims.values()].at(-1)!.paragraph, 2);
    desk.write("More.", { mode: "append", title: "Other results" });
    assert.deepEqual([...desk.view.claims.values()].filter(({ slot, state }) => slot === "heading" && state === "active").map(({ current }) => current.content.cm), ["Other results"]);
    assert.deepEqual(former().slice(-2), [claims[0]!.id, undefined], "a title continues the title before it");
  });

  test("revise keeps handle and place, and only the new version counts", () => {
    const desk = new Desk();
    const [first] = desk.paper({ text: RESULTS }) as [Handle];
    const [title, { handle }] = desk.write(`It gains 77% [[${first}]].\nIt is so.`).lines as [LineReport, LineReport];
    assert.equal(desk.label(handle!), "rejected D number_missing");
    const { recorded, lines } = desk.revise(handle!, `It gains 19% [[${first}]].`);
    assert.deepEqual([recorded, lines.map(({ line }) => line)], [true, [1]]);
    assert.equal(desk.label(handle!), "unverified");
    assert.equal(desk.view.claim(handle!)!.current.version, 2);
    desk.retract(handle!);
    assert.equal(desk.label(handle!), "none");
    assert.throws(() => desk.revise(handle!, "Again."), { code: "retracted" });
    assert.throws(() => desk.retract("c:00000"), { code: "unknown_claim" });
    assert.deepEqual(desk.revise(title.handle!, "Outcomes").lines.map(({ line }) => line), [0]);
    assert.throws(() => desk.retract(title.handle!), { code: "wrong_place" }, "a section has a title");
    desk.retract([...desk.view.claims.values()].at(-1)!.handle!, PERSON);
    assert.deepEqual(desk.ledger.events.flatMap((event) => (event.type === "claim.retracted" ? [event.data.reason] : [])), ["revised_away", "human"]);
  });

  test("nothing is written before a person confirmed a plan", () => {
    const desk = new Desk();
    const session = desk.id();
    desk.record({ type: "session.branched", actor: PERSON, session, data: { document: "review", parent: desk.session, from: 3 } });
    desk.start(session);
    desk.session = session;
    assert.throws(() => desk.write("Text."), { name: "ClaimCommandError", code: "no_plan" });
  });
});

describe("reading order and branches", () => {
  test("a search that the ledger does not have shows nothing", () => {
    const desk = new Desk();
    const handle = desk.show({ kind: "search", trace: desk.id() }, "q");
    assert.equal(problemOf(desk.line(`{n ${handle}} trials of this kind`)), "D-HANDLE unknown_handle");
  });

  test("a handle counts only if this history issued it before the claim", () => {
    const desk = new Desk();
    const trunk = desk.session;
    const branch = desk.branch();
    const [first] = desk.paper({ text: RESULTS }) as [Handle];
    desk.session = branch;
    assert.equal(problemOf(desk.line(`It helps [[${first}]].`)), "D-READ-ORDER not_read_before");
    desk.show(desk.view.resolve(first, Infinity)!.target, "e", branch);
    const again = desk.ledger.events.findLast((event) => event.type === "handle.issued")!.data.handle;
    assert.equal(problemOf(desk.line(`It helps [[${again}]].`)), "ok");
    desk.session = trunk;
    assert.equal(problemOf(desk.line(`It helps [[${first}]].`)), "ok");
  });

  test("a claim of another branch is neither visible nor a premise", () => {
    const desk = new Desk();
    const [first] = desk.paper({ text: RESULTS }) as [Handle];
    const trunk = desk.session;
    const branch = desk.branch();
    desk.session = branch;
    const claim = desk.line(`{q} [[${first} ${WHOLE}]]`).handle!;
    desk.session = trunk;
    assert.equal(problemOf(desk.line(`{i ${claim}} So it helps.`)), "D-READ-ORDER not_read_before");
    assert.equal(desk.view.claim(claim), null);
  });

  test("a later session continues the document with all its handles", () => {
    const desk = new Desk();
    const [first] = desk.paper({ text: RESULTS }) as [Handle];
    const next = desk.id();
    desk.start(next, { session: desk.session, seq: desk.ledger.head.seq });
    desk.session = next;
    assert.equal(problemOf(desk.line(`It helps [[${first}]].`)), "ok");
  });
});

describe("D-MOVE: no fishing for a wording the checker accepts", () => {
  const setup = () => {
    const desk = new Desk();
    const [a, b] = desk.paper({ text: `${RESULTS}\n\n${LIMITS}` }) as [Handle, Handle];
    const { handle } = desk.write(`It helps [[${a}]].`).lines[1]!;
    desk.verdict(handle!, "M-SUPPORT-CHECK", "fail");
    return { desk, a, b, claim: handle! };
  };

  test("a rejected line cannot be reworded, by whatever tool", () => {
    const { desk, a, claim } = setup();
    assert.equal(problemOf(desk.revise(claim, `It surely helps [[${a}]].`).lines[0]!), "D-MOVE move_not_allowed");
    assert.equal(problemOf(desk.revise(claim, `It surely helps [[${a}]] [[${a}]].`).lines[0]!), "D-MOVE move_not_allowed");
    assert.equal(problemOf(desk.revise(claim, `It gains [[${a} = "19%"]].`).lines[0]!), "D-MOVE move_not_allowed");
    assert.equal(problemOf(desk.write(`It surely helps [[${a}]].`).lines[0]!), "D-MOVE move_not_allowed");
    assert.equal(problemOf(desk.line(`It surely helps [[${a}]].`, { mode: "append" })), "D-MOVE move_not_allowed");
    desk.retract(claim);
    assert.equal(problemOf(desk.line(`It surely helps [[${a}]].`)), "D-MOVE move_not_allowed");
  });

  test("the same words read again are the same evidence", () => {
    const { desk } = setup();
    const [again] = desk.paper({ text: `${RESULTS}\n\n${LIMITS}` }) as [Handle];
    assert.equal(problemOf(desk.line(`It surely helps [[${again}]].`)), "D-MOVE move_not_allowed");
    const [elsewhere] = desk.paper({ id: "doi:10.1000/mirror", text: RESULTS }) as [Handle];
    assert.equal(problemOf(desk.line(`It surely helps [[${elsewhere}]].`)), "D-MOVE move_not_allowed");
  });

  test("asked twice about one version, the checker has rejected it once; and what a person wrote is no attempt of the model", () => {
    const { desk, a, claim } = setup();
    const attempts = () => attemptsOn(desk.view, desk.view.claim(claim)!.current.content.evidence.map(({ fragment }) => fragment));
    desk.verdict(claim, "M-SUPPORT-CHECK", "fail");
    desk.verdict(claim, "M-SUPPORT-CHECK", "pass");
    assert.deepEqual(attempts(), { own: 1, total: 1 });
    desk.verdict(desk.line(`It surely helps [[${a}]].`, { actor: PERSON }).handle!, "M-SUPPORT-CHECK", "fail");
    assert.deepEqual(attempts(), { own: 1, total: 1 });
    const other = setup().desk;
    const [c] = other.paper({ id: "doi:10.1000/c", text: SHORT }) as [Handle];
    other.verdict(other.line(`It helps [[${c}]].`, { actor: PERSON }).handle!, "M-SUPPORT-CHECK", "fail");
    assert.equal(problemOf(other.line(`It surely helps [[${c}]].`)), "ok");
  });

  test("allowed moves: quote, other evidence, retract; and a person may reword", () => {
    const { desk, a, b, claim } = setup();
    assert.equal(desk.revise(claim, `{q} [[${a} ${WHOLE}]]`).recorded, true);
    assert.equal(problemOf(desk.line(`It is slower [[${b}]].`)), "ok");
    assert.equal(problemOf(desk.line(`It surely helps [[${a}]].`, { actor: PERSON })), "ok");
  });

  test("more evidence starts a new line, which inherits the attempts of its parts; then the claim is parked", () => {
    const desk = new Desk({ policy: { support: { max_attempts_per_line: 2 } } });
    const [a, b] = desk.paper({ text: `${RESULTS}\n\n${LIMITS}` }) as [Handle, Handle];
    const first = desk.line(`It helps [[${a}]].`).handle!;
    desk.verdict(first, "M-SUPPORT-CHECK", "fail");
    assert.throws(() => parkClaim(desk, { session: desk.session, claim: first }), { code: "not_exhausted" });
    const second = desk.revise(first, `It helps [[${a}]] [[${b}]].`).lines[0]!;
    assert.equal(problemOf(second), "ok");
    desk.verdict(second.handle!, "M-SUPPORT-CHECK", "fail");
    for (let n = 0; n < 2; n++) parkClaim(desk, { session: desk.session, claim: first });
    assert.equal(desk.view.claim(first)!.state, "parked");
    assert.equal(desk.ledger.events.filter(({ type }) => type === "claim.parked").length, 1);
    const [c] = desk.paper({ id: "doi:10.1000/c", text: `Another work says that ${RESULTS}` });
    assert.equal(problemOf(desk.line(`It helps [[${a}]] [[${b}]] [[${c}]].`)), "D-MOVE attempts_exhausted");
    assert.equal(problemOf(desk.line(`All of them agree [[${b}]] [[${c!}]].`)), "ok");
  });

  test("the same words cannot be tried on one passage after another, whatever their signs and capitals", () => {
    const desk = new Desk({ policy: { support: { max_attempts_per_line: 2 } } });
    const [a, b, c, d] = ["a", "b", "c", "d"].map((name) => desk.paper({ id: `doi:10.1000/${name}`, text: `The work ${name} says that ${RESULTS}` })[0]!) as [Handle, Handle, Handle, Handle];
    const first = desk.line(`It helps in 9% of them [[${a}]].`).handle!;
    desk.verdict(first, "M-SUPPORT-CHECK", "fail");
    // Whoever had the wrong passage names the right one, and may do so.
    const second = desk.line(`It helps, in 9% of them! [[${b}]].`);
    assert.equal(problemOf(second), "ok");
    desk.verdict(second.handle!, "M-SUPPORT-CHECK", "fail");
    for (const line of [`It helps in 9% of them [[${c}]].`, `IT HELPS in [[${c} = "9%"]] of them.`, `It helps (in 9% of them) [[${c}]] [[${d}]].`]) {
      const [problem] = desk.line(line).problems;
      assert.equal(problem?.reason, "attempts_exhausted", line);
      assert.match(problem!.detail!, /^The checker has rejected this statement on other evidence as often as the policy allows/);
    }
    assert.equal(problemOf(desk.line(`It helps in 9% of them [[${c}]].`, { actor: PERSON })), "ok", "a person is not bound by it");
    for (const line of [`It helps in 19% of them [[${c}]].`, `In 9% of them it helps [[${c}]].`]) assert.equal(problemOf(desk.line(line)), "ok", "another statement is another question");
  });

  test("the line of a claim is the hash that EVENTS.md describes, whatever the wording", () => {
    const [first, second] = [results, limits].map((handle) => (shared.view.resolve(handle, Infinity)!.target as { fragment: Ulid }).fragment) as [Ulid, Ulid];
    const handles = [`It helps [[${limits}]] [[${results}]].`, `Both say so [[${results}]] [[${limits}]] [[${results}]].`, `It helps [[${limits}]].`].map((line) => shared.line(line).handle!);
    assert.deepEqual(handles.map((handle) => shared.view.claim(handle)!.current.content.line), [[first, second].sort(), [first, second].sort(), [second]].map((fragments) => hashJson(["review", fragments])));
  });

  test("attempts add up over all claims on the same words and on parts of them, in whatever order they were rejected", () => {
    const desk = new Desk({ policy: { support: { max_attempts_per_line: 9 } } });
    const handles = desk.paper({ text: `${RESULTS}\n\n${LIMITS}\n\n${RESULTS.replaceAll("dense", "sparse")}` }) as [Handle, Handle, Handle];
    const [a, b, c] = handles;
    const claims = [`It helps [[${a}]] [[${b}]].`, `It helps [[${a}]].`, `It surely helps [[${a}]].`].map((line) => desk.line(line).handle!);
    for (const claim of claims) desk.verdict(claim, "M-SUPPORT-CHECK", "fail");
    const on = (...some: Handle[]) => attemptsOn(desk.view, some.map((handle) => (desk.view.resolve(handle, Infinity)!.target as { fragment: Ulid }).fragment));
    assert.deepEqual([on(a), on(b), on(a, b), on(a, b, c)], [{ own: 2, total: 2 }, { own: 0, total: 0 }, { own: 1, total: 3 }, { own: 0, total: 3 }]);
    assert.deepEqual(recheckClaims(desk, { session: desk.session }), [], "a claim is no forbidden move because it was rejected itself");
  });

  test("an inconclusive verdict is not a rejection, and a later pass does not erase one", () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: RESULTS }) as [Handle];
    const claim = desk.line(`It helps [[${a}]].`).handle!;
    desk.verdict(claim, "M-SUPPORT-CHECK", "inconclusive");
    assert.equal(desk.revise(claim, `It surely helps [[${a}]].`).recorded, true);
    desk.verdict(claim, "M-SUPPORT-CHECK", "fail");
    desk.verdict(claim, "M-SUPPORT-CHECK", "pass");
    assert.equal(desk.revise(claim, `It really helps [[${a}]].`).recorded, false);
  });
});

describe("D-QUOTE-LEN: the ledger never holds more of a source than the policy allows", () => {
  /** Words of six characters, and each two of them are a sentence. */
  const long = Array.from({ length: 200 }, (_, i) => `${i % 2 === 0 ? "Word" : "wor"}${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}${i % 2 === 0 ? "" : "."}`);
  const setup = (redistributable: boolean) => {
    const desk = new Desk({ policy: { release: { max_quote_chars: 100, max_quoted_chars_per_source: 220 } } });
    const [fragment] = desk.paper({ text: long.join(" "), redistributable }) as [Handle];
    const quote = (from: number, words: number) => `{q} [[${fragment} "${long.slice(from, from + words).join(" ")}"]]`;
    return { desk, fragment, quote };
  };

  test("no single anchor or quotation above the limit, for any source", () => {
    const { desk, fragment, quote } = setup(true);
    assert.equal(problemOf(desk.line(quote(0, 14))), "ok");
    assert.equal(problemOf(desk.line(quote(0, 16))), "D-QUOTE-LEN quote_too_long");
    const [a, b] = [`A${"a".repeat(98)}.`, `B${"b".repeat(99)}.`] as const;
    const [exact] = desk.paper({ id: "doi:10.1000/exact", text: `${a} ${b} And more.` }) as [Handle];
    assert.equal(problemOf(desk.line(`{q} [[${exact} "${a}"]]`)), "ok", "exactly the limit");
    assert.equal(problemOf(desk.line(`{q} [[${exact} "${b}"]]`)), "D-QUOTE-LEN quote_too_long", "one more");
    assert.equal(problemOf(desk.line(`{q} [[${fragment} "${long.slice(0, 3).join(" ")}" … "${long.slice(101, 104).join(" ")}"]]`)), "D-QUOTE-LEN quote_too_long");
    assert.equal(problemOf(desk.line(`Something [[${fragment} "${long.slice(0, 20).join(" ")}"]].`)), "D-QUOTE-LEN quote_too_long");
  });

  test("the total per source counts every passage once, also those of retracted claims and of the same command", () => {
    const { desk, quote } = setup(false);
    const first = desk.line(quote(0, 12));
    assert.equal(problemOf(first), "ok");
    assert.equal(problemOf(desk.line(quote(0, 12))), "ok", "the same words again take no more of the source");
    desk.retract(first.handle!);
    assert.equal(problemOf(desk.line(quote(20, 12))), "ok");
    assert.equal(problemOf(desk.line(quote(40, 12))), "D-QUOTE-LEN source_quota_exceeded");
    const fresh = setup(false);
    const report = fresh.desk.write([0, 20, 40].map((from) => fresh.quote(from, 12)).join("\n"));
    assert.deepEqual(report.lines.map(({ accepted }) => accepted), [true, true, true, false]);
    assert.equal(fresh.desk.view.claims.size, 0);
  });

  test("an anchor that is nowhere can still begin with the words of the source", () => {
    const { desk, fragment, quote } = setup(false);
    const half = (from: number, words = 12) => `{q} [[${fragment} "${long.slice(from, from + words).join(" ")}" … "words that nobody wrote"]]`;
    assert.equal(problemOf(desk.line(half(0, 15))), "D-QUOTE-LEN quote_too_long");
    assert.deepEqual([0, 0, 20].map((from) => problemOf(desk.line(half(from)))), Array(3).fill("D-ANCHOR anchor_not_found"), "83 characters each, and 23 of the author");
    assert.equal(problemOf(desk.line(half(40))), "D-QUOTE-LEN source_quota_exceeded");
    assert.equal(problemOf(desk.line(quote(60, 6))), "D-QUOTE-LEN source_quota_exceeded");
  });

  test("the lines of a section that is written anew count in the same command, too", () => {
    const { desk, quote } = setup(false);
    const lines = (words: number) => [0, 20, 40].map((from) => quote(from, words)).join("\n");
    assert.equal(desk.write(lines(4)).recorded, true, "81 characters");
    assert.equal(desk.write(lines(12)).recorded, false, "249 characters");
    assert.equal(desk.write(lines(10)).recorded, true, "207 characters");
  });

  // A passage of n words has 7n - 1 characters.
  test("the total may reach the limit and not pass it; it concerns one source that may not be passed on", () => {
    const { desk, quote } = setup(false);
    for (const from of [0, 20, 40, 60]) assert.equal(problemOf(desk.line(quote(from, 8))), "ok", "4 passages of 55 characters are 220");
    assert.equal(problemOf(desk.line(quote(80, 2))), "D-QUOTE-LEN source_quota_exceeded");
    const [other] = desk.paper({ id: "doi:10.1000/other", text: `Other ${long.join(" ")}`, redistributable: false }) as [Handle];
    assert.equal(problemOf(desk.line(`{q} [[${other} "${long.slice(80, 94).join(" ")}"]]`)), "ok", "another source has a total of its own");
    const open = setup(true);
    for (const from of [0, 20, 40, 60, 80]) assert.equal(problemOf(open.desk.line(open.quote(from, 14))), "ok");
  });

  test("what passages have in common counts once, in whatever order they come", () => {
    const { desk, quote } = setup(false);
    for (const [from, words] of [[10, 12], [4, 12], [0, 10]] as const) assert.equal(problemOf(desk.line(quote(from, words))), "ok");
    assert.equal(problemOf(desk.line(quote(30, 8))), "ok", "22 words and 8 more are 153 and 55 characters");
    assert.equal(problemOf(desk.line(quote(50, 2))), "D-QUOTE-LEN source_quota_exceeded");
  });

  test("the words around a value are words of the source as well", () => {
    const { desk } = setup(false);
    const parts = [0, 20, 40, 60].map((from, i) => `${long.slice(from, from + 10).join(" ")} ${i + 41}`);
    const [a] = desk.paper({ id: "doi:10.1000/numbers", text: parts.join(" and "), redistributable: false }) as [Handle];
    const value = (i: number) => `It has [[${a} = "${i + 41}" in "${parts[i]}"]].`;
    // Each takes 72 characters, and 2 for the value itself.
    assert.deepEqual([0, 0, 1].map((i) => problemOf(desk.line(value(i)))), ["ok", "ok", "ok"]);
    assert.equal(problemOf(desk.line(value(2))), "D-QUOTE-LEN source_quota_exceeded");
    const [b] = desk.paper({ id: "doi:10.1000/open", text: `${long.slice(0, 15).join(" ")} 41` }) as [Handle];
    assert.equal(problemOf(desk.line(`It has [[${b} = "41" in "${long.slice(0, 15).join(" ")} 41"]].`)), "D-QUOTE-LEN quote_too_long");
  });

  test("under a stricter policy the first passages stay, as far as they fit", () => {
    const { desk, quote } = setup(false);
    const claims = [0, 20, 40].map((from) => desk.line(quote(from, 8)).handle!);
    const strict = { ...desk.view.policy, release: { ...desk.view.policy.release, max_quoted_chars_per_source: 120 } };
    desk.record({ type: "policy.recorded", actor: KERNEL, data: { hash: hashJson(strict), policy: strict } });
    desk.continue(null, undefined, hashJson(strict));
    recheckClaims(desk, { session: desk.session });
    assert.deepEqual(claims.map((claim) => desk.label(claim)), ["verified D", "verified D", "rejected D source_quota_exceeded"]);
  });
});

describe("premises", () => {
  const setup = () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: `${RESULTS} It needs only 1,000 training pairs.` }) as [Handle];
    const quote = (anchor: string) => `{q} [[${a} ${anchor}]]`;
    const premise = desk.line(quote(WHOLE)).handle!;
    const inference = desk.line(`{i ${premise}} So 1,000 pairs suffice.`).handle!;
    return { desk, a, quote, premise, inference };
  };

  test("an inference is verified when its premises are and a person signed it; it may use their numbers", () => {
    const { desk, inference } = setup();
    assert.equal(desk.label(inference), "unverified");
    desk.decide(inference, "sign");
    assert.equal(desk.label(inference), "verified H");
  });

  test("a premise that changes after the inference takes the inference down, signed or not", () => {
    const { desk, quote, premise, inference } = setup();
    desk.decide(inference, "sign");
    const report = desk.revise(premise, quote('"It needs only 1,000 training pairs."'));
    assert.deepEqual(report.stale, [inference]);
    assert.equal(desk.label(inference), "rejected D premise_revised");
    desk.decide(inference, "sign");
    assert.equal(desk.label(inference), "rejected D premise_revised");
    assert.equal(desk.revise(inference, `{i ${premise}} So 1,000 pairs suffice.`).recorded, true);
    assert.equal(desk.label(inference), "unverified");
  });

  test("the report of a change names every inference above it, but none that is gone or goes with it", () => {
    const { desk, quote, premise, inference } = setup();
    const second = desk.line(`{i ${inference}} And so on.`).handle!;
    desk.retract(desk.line(`{i ${premise}} It was said.`).handle!);
    assert.deepEqual(desk.revise(premise, quote('"It needs only 1,000 training pairs."')).stale, [inference, second]);
    const [below] = desk.write(quote('"It needs only 1,000 training pairs."'), { section: "both" }).lines.slice(-1);
    assert.equal(desk.write(`{i ${below!.handle}} So it is.`, { section: "both", mode: "append" }).recorded, true);
    const elsewhere = desk.line(`{i ${below!.handle}} So it is here, too.`).handle!;
    assert.deepEqual(desk.write("Nothing is left.", { section: "both" }).stale, [elsewhere]);
  });

  test("a retracted premise takes it down, and nothing new can be inferred from it", () => {
    const { desk, premise, inference } = setup();
    assert.deepEqual(desk.retract(premise).stale, [inference]);
    assert.equal(desk.label(inference), "rejected D inactive_premise");
    assert.equal(problemOf(desk.line(`{i ${premise}} It follows.`)), "D-KIND inactive_premise");
  });

  test("a circle of inferences never holds: one of them is always older than its premise", () => {
    const { desk, premise, inference } = setup();
    const second = desk.line(`{i ${inference}} And so on.`).handle!;
    assert.equal(desk.revise(inference, `{i ${second},${premise}} So it goes.`).recorded, true);
    for (const claim of [inference, second]) desk.decide(claim, "sign");
    assert.equal(desk.label(second), "rejected D premise_revised");
    assert.equal(desk.label(inference), "rejected D premise_rejected");
  });

  test("an inference cannot rest on itself", () => {
    const { desk, premise, inference } = setup();
    assert.equal(desk.revise(inference, `{i ${inference},${premise}} So it is so.`).recorded, true);
    desk.decide(inference, "sign");
    assert.equal(desk.label(inference), "rejected D premise_revised");
  });

  test("a premise is gone if it was revised and retracted, if a person decided to retract it, or if the ledger does not have it", () => {
    const revised = setup();
    revised.desk.revise(revised.premise, revised.quote('"It needs only 1,000 training pairs."'));
    revised.desk.retract(revised.premise);
    const decided = setup();
    decided.desk.revise(decided.premise, decided.quote('"It needs only 1,000 training pairs."'));
    decided.desk.decide(decided.premise, "retract");
    for (const { desk, inference } of [revised, decided]) {
      desk.decide(inference, "sign");
      assert.equal(desk.label(inference), "rejected D inactive_premise");
    }
    const { desk, premise, inference } = setup();
    desk.decide(inference, "sign");
    const { id } = desk.view.claim(premise)!;
    const events = desk.ledger.events.filter(({ type, data }) => !(type === "claim.asserted" && (data as { claim: Ulid }).claim === id));
    const view = new DocumentView(foldEvents(events, documentState), desk.session, readFrom(desk.blobs));
    assert.deepEqual(labelClaims(view).get(desk.view.claim(inference)!.id)!.result, { label: "rejected", by: "D", reason: "inactive_premise" });
  });

  test("premises that many claims share are judged once", () => {
    const { desk, premise } = setup();
    let layer = [premise, premise];
    for (let i = 0; i < 16; i++) layer = desk.write(layer.map(() => `{i ${layer.join()}} So it goes.`).join("\n"), { section: `layer-${i}` }).lines.slice(-2).map(({ handle }) => handle!);
    const { view } = desk;
    const [ask, find] = [view.decisionsOn.bind(view), view.versionAt.bind(view)];
    let left = 5 * view.claims.size;
    view.decisionsOn = (version) => { assert.ok(left-- > 0, "the same claims are judged again and again"); return ask(version); };
    const last = view.claim(layer[0]!)!;
    assert.equal(labelClaims(view).get(last.id)!.result.reason, "premise_unverified");
    left = 5 * view.claims.size;
    view.versionAt = (claim, seq) => { assert.ok(left-- > 0, "the same numbers are collected again and again"); return find(claim, seq); };
    assert.deepEqual(new Set(evidenceNumbers(view, last.current.content, last.current.seq).map(([text]) => text)), new Set(["BM25", "9", "19", "20", "5", "1,000", "3", "3.2e-5"]));
  });

  test("a claim of the section that is being replaced cannot be a premise in it", () => {
    const { desk, a } = setup();
    const claim = desk.write(`{q} [[${a} ${WHOLE}]]`).lines[1]!.handle!;
    assert.equal(problemOf(desk.write(`{i ${claim}} It follows.`).lines[0]!), "D-KIND inactive_premise");
  });
});

describe("labels from the ledger", () => {
  const paraphrase = (options: ConstructorParameters<typeof Desk>[0], paper: Partial<Parameters<Desk["paper"]>[0]> = {}) => {
    const desk = new Desk(options);
    const [a] = desk.paper({ text: RESULTS, ...paper }) as [Handle];
    return { desk, claim: desk.line(`It helps [[${a}]].`).handle!, a };
  };

  test("only the verdict of the current auditor counts, and only for the current version", () => {
    const { desk, claim, a } = paraphrase({ auditor: true });
    assert.equal(desk.label(claim), "pending");
    assert.deepEqual(desk.status(claim).result.missing, ["M-SUPPORT-AUDIT"]);
    desk.verdict(claim, "M-SUPPORT-CHECK", "pass");
    assert.equal(desk.label(claim), "pending", "the checker has no say in the label");
    desk.verdict(claim, "M-SUPPORT-AUDIT", "pass");
    assert.equal(desk.label(claim), "verified M");
    const other = desk.line(`It helps a lot [[${a}]].`).handle!;
    desk.verdict(other, "M-SUPPORT-AUDIT", "pass", auditor("judge-2"));
    assert.equal(desk.label(claim), "pending", "another model answers, so the old verdict no longer counts");
    const failed = desk.verdict(claim, "M-SUPPORT-AUDIT", "fail", auditor("judge-2"));
    assert.equal(desk.label(claim), "rejected M not_supported");
    desk.signAgainst(claim, failed);
    assert.equal(desk.label(claim), "verified H");
    desk.revise(claim, `It certainly helps [[${a}]].`);
    assert.equal(desk.label(claim), "pending", "a new version starts without verdicts and signatures");
  });

  test("the auditor is the one of the session: verdicts of another one wait until he is back", () => {
    const { desk, claim } = paraphrase({ auditor: true });
    desk.verdict(claim, "M-SUPPORT-AUDIT", "pass");
    desk.continue("judge-2");
    assert.equal(desk.label(claim), "pending", "the new auditor has not judged yet");
    desk.verdict(claim, "M-SUPPORT-AUDIT", "fail", auditor("judge-2"));
    assert.equal(desk.label(claim), "rejected M not_supported");
    desk.continue(null);
    assert.equal(desk.label(claim), "unverified", "without an auditor every paraphrase is unverified");
    desk.continue("judge-1");
    assert.equal(desk.label(claim), "verified M");
    desk.continue("judge-1", "Be strict.");
    assert.equal(desk.label(claim), "pending", "the same model with another prompt is another auditor");
    desk.verdict(claim, "M-SUPPORT-AUDIT", "inconclusive");
    assert.equal(desk.label(claim), "unverified cannot_determine");
  });

  test("a pass counts when an audit has come to its end, a fail at once", () => {
    const { desk, claim, a } = paraphrase({ auditor: true });
    const other = desk.line(`It helps a lot [[${a}]].`).handle!;
    desk.startAudit();
    desk.verdict(claim, "M-SUPPORT-AUDIT", "pass");
    desk.verdict(other, "M-SUPPORT-AUDIT", "fail");
    const labels = () => [claim, other].map((handle) => desk.label(handle));
    assert.deepEqual(labels(), ["pending", "rejected M not_supported"], "the audit is under way");
    assert.deepEqual(desk.status(claim).result.missing, ["M-SUPPORT-AUDIT"]);
    desk.endAudit("aborted");
    assert.deepEqual(labels(), ["pending", "rejected M not_supported"], "nobody knows whether this auditor notices anything");
    desk.continue("judge-2");
    desk.startAudit();
    desk.endAudit();
    desk.continue("judge-1");
    assert.deepEqual(labels(), ["pending", "rejected M not_supported"], "an audit by somebody else");
    desk.startAudit();
    desk.endAudit();
    assert.deepEqual(labels(), ["verified M", "rejected M not_supported"], "the next complete audit by the same auditor covers earlier answers");
    const third = desk.line(`It helps very much [[${a}]].`).handle!;
    desk.startAudit();
    desk.verdict(third, "M-SUPPORT-AUDIT", "pass");
    assert.equal(desk.label(third), "pending", "an earlier audit says nothing about this one");
    desk.endAudit();
    assert.equal(desk.label(third), "verified M");
  });

  test("an audit of another document, on another branch, or that ended there is none of this one", () => {
    const { desk, claim } = paraphrase({ auditor: true });
    const other = desk.branch();
    desk.verdict(claim, "M-SUPPORT-AUDIT", "pass");
    assert.equal(desk.label(claim), "verified M");
    const label = (type: "audit.started" | "audit.completed", change: (event: LedgerEvent) => void) => {
      const events = structuredClone(desk.ledger.events) as LedgerEvent[];
      for (const event of events) if (event.type === type) change(event);
      const view = new DocumentView(foldEvents(events, documentState), desk.session, readFrom(desk.blobs));
      return labelClaims(view).get(desk.view.claim(claim)!.id)!.result.label;
    };
    assert.equal(label("audit.started", () => {}), "verified");
    assert.equal(label("audit.started", (event) => { (event.data as { document: string }).document = "another"; }), "pending");
    for (const type of ["audit.started", "audit.completed"] as const) assert.equal(label(type, (event) => { event.session = other; }), "pending", type);
  });

  test("a verdict outside of every audit is none", () => {
    const { desk, claim } = paraphrase({ auditor: true });
    const { current } = desk.view.claim(claim)!;
    const common = { target: { claim: current.claim, version: 1 }, code: "M-SUPPORT-AUDIT" as const, algorithm: "support@1", inputs: [], flags: [] };
    desk.record({ type: "check.recorded", actor: auditor(), session: desk.session, data: { ...common, check: desk.id(), verdict: "pass" } });
    desk.startAudit();
    desk.endAudit();
    desk.record({ type: "check.recorded", actor: auditor(), session: desk.session, data: { ...common, check: desk.id(), verdict: "fail", reason: "not_supported" } });
    assert.equal(desk.label(claim), "pending");
  });

  test("a signature overrules the failed verdict that it names, and no other", () => {
    const { desk, claim } = paraphrase({ auditor: true });
    desk.decide(claim, "sign");
    assert.equal(desk.label(claim), "verified H", "nobody has said anything against it");
    const first = desk.verdict(claim, "M-SUPPORT-AUDIT", "fail");
    assert.equal(desk.label(claim), "rejected M not_supported", "the person has not read this verdict");
    desk.decide(claim, "sign");
    assert.equal(desk.label(claim), "rejected M not_supported", "nor said that it is wrong");
    desk.signAgainst(claim, first);
    assert.equal(desk.label(claim), "verified H");
    const second = desk.verdict(claim, "M-SUPPORT-AUDIT", "fail", auditor("judge-2"));
    assert.equal(desk.label(claim), "rejected M not_supported", "another auditor, another verdict");
    desk.signAgainst(claim, second);
    assert.equal(desk.label(claim), "verified H");
    desk.verdict(claim, "M-SUPPORT-AUDIT", "pass", auditor("judge-3"));
    assert.equal(desk.label(claim), "verified H", "a pass is nothing to overrule");
  });

  test("where the session has no auditor, no audit counts, whoever held it", () => {
    const { desk, claim } = paraphrase({});
    desk.startAudit();
    desk.verdict(claim, "M-SUPPORT-AUDIT", "fail");
    desk.endAudit();
    assert.equal(desk.label(claim), "unverified");
  });

  test("nobody asks until the answer pleases: the first verdict of a verifier counts, unless it failed for a technical reason", () => {
    for (const [answers, label] of [
      [["timeout"], "unverified timeout"], [["fail", "pass"], "rejected M not_supported"], [["pass", "fail"], "verified M"], [["cannot_determine", "pass"], "unverified cannot_determine"], [["between_thresholds", "pass"], "unverified between_thresholds"],
      ...(["offline", "timeout", "worker_unavailable", "checker_error", "malformed_output", "provider_refusal", "provider_error", "model_mismatch"] as const).flatMap((reason) => [[[reason, "pass", "fail"], "verified M"], [[reason, "fail", "pass"], "rejected M not_supported"], [[reason, reason], `unverified ${reason}`]] as const),
    ] as const) {
      const { desk, claim } = paraphrase({ auditor: true });
      for (const answer of answers) desk.verdict(claim, "M-SUPPORT-AUDIT", answer === "pass" || answer === "fail" ? answer : "inconclusive", undefined, answer === "pass" || answer === "fail" ? { method: { call: desk.id() } } : { reason: answer });
      assert.equal(desk.label(claim), label, answers.join());
    }
  });

  test("a verdict belongs to words and passages: whoever writes both again has asked nothing new", () => {
    const { desk, claim, a } = paraphrase({ auditor: true });
    const [b] = desk.paper({ id: "doi:10.1000/b", text: LIMITS }) as [Handle];
    const [mirror] = desk.paper({ text: RESULTS, file: "the same paper from another server" }) as [Handle];
    const verdict = desk.verdict(claim, "M-SUPPORT-AUDIT", "fail");
    const again = [`It helps [[${a}]].`, `It helps  [[${a}]] [[${a}]].`, `It [[${a}]] helps.`, `It helps [[${mirror}]].`].map((line) => desk.line(line).handle!);
    for (const handle of again) assert.equal(desk.label(handle), "rejected M not_supported");
    desk.revise(claim, `It surely helps [[${a}]].`);
    assert.equal(desk.label(claim), "pending");
    desk.revise(claim, `It helps [[${a}]].`);
    assert.equal(desk.label(claim), "rejected M not_supported", "and back again");
    desk.signAgainst(again[0]!, verdict);
    assert.deepEqual([desk.label(again[0]!), desk.label(claim)], ["verified H", "rejected M not_supported"], "a signature belongs to one version, and names this verdict");
    for (const line of [`It helps! [[${a}]].`, `It helps [[${b}]].`, `It helps [[${a}]] [[${b}]].`, `It helps [[${a} = "9%"]].`]) assert.equal(desk.label(desk.line(line).handle!), "pending", `${line} is another question`);
  });

  test("a pass, too, belongs to words and passages, but not to another branch", () => {
    const { desk, claim, a } = paraphrase({ auditor: true });
    const start = desk.session;
    desk.session = desk.branch();
    desk.verdict(desk.line(`It helps [[${a}]].`).handle!, "M-SUPPORT-AUDIT", "pass");
    assert.equal(desk.label(claim), "verified M", "it was there when the branch began");
    desk.session = start;
    assert.equal(desk.label(claim), "pending");
    desk.startAudit();
    desk.verdict(claim, "M-SUPPORT-AUDIT", "pass");
    const again = desk.line(`It helps [[${a}]].`).handle!;
    assert.equal(desk.label(again), "pending");
    desk.endAudit();
    assert.equal(desk.label(again), "verified M");
  });

  test("a statement that passes after the auditor has rejected another one on its passage, or the same words elsewhere, says so", () => {
    const { desk, claim, a } = paraphrase({ auditor: true });
    const [b, c] = ["b", "c"].map((name) => desk.paper({ id: `doi:10.1000/${name}`, text: `${LIMITS} The work ${name} says so.` })[0]!) as [Handle, Handle];
    const flags = (handle: Handle) => desk.status(handle).flags.filter((flag) => flag === "post_audit_revision").length;
    const beside = desk.line(`The gain is 9% [[${a}]].`).handle!;
    desk.verdict(claim, "M-SUPPORT-AUDIT", "fail");
    desk.verdict(beside, "M-SUPPORT-AUDIT", "pass");
    assert.deepEqual([desk.label(beside), flags(beside)], ["verified M", 0], "it was there before anybody knew the verdict");
    const moved = desk.line(`The gain is 9% [[${a}]].`).handle!;
    assert.deepEqual([desk.label(moved), flags(moved)], ["verified M", 0], "and still is, where its section is written anew");
    for (const line of [`It surely helps [[${a}]].`, `It surely helps [[${b}]] [[${a}]].`, `It helps [[${b}]].`, `It helps! [[${c}]].`]) {
      const handle = desk.line(line).handle!;
      desk.startAudit();
      desk.verdict(handle, "M-SUPPORT-AUDIT", "pass");
      assert.deepEqual([desk.label(handle), flags(handle)], ["pending", 0], "the flag must not tell what the auditor thinks before it counts");
      desk.endAudit();
      assert.deepEqual([desk.label(handle), flags(handle)], ["verified M", 1], line);
    }
    const elsewhere = desk.line(`Sparse methods need fewer data [[${c}]].`).handle!;
    desk.verdict(elsewhere, "M-SUPPORT-AUDIT", "pass");
    const refused = desk.line(`It helps everybody [[${a}]].`).handle!;
    desk.verdict(refused, "M-SUPPORT-AUDIT", "fail");
    assert.deepEqual([flags(elsewhere), flags(refused)], [0, 0], "a rejection speaks for itself, and other evidence has nothing to explain");
  });

  test("any part of its identity makes a verifier another one, the single call does not", () => {
    const zero: Sha256 = `sha256:${"0".repeat(64)}`;
    const method = { prompt: zero, params: zero, revision: "1", weights: zero };
    const others: [Actor, CheckMethod][] = [
      [{ ...auditor(), provider: "other" } as Actor, method], [{ ...auditor(), family: "faux/c" } as Actor, method], [{ kind: "tool", name: "minicheck", version: "1" }, method], [{ kind: "tool", name: "minicheck", version: "2" }, method],
      ...(["prompt", "params", "weights"] as const).map((part): [Actor, CheckMethod] => [auditor(), { ...method, [part]: `sha256:${"1".repeat(64)}` }]), [auditor(), { ...method, revision: "2" }],
    ];
    for (const [actor, how] of others) {
      const { desk, claim, a } = paraphrase({ auditor: true });
      desk.verdict(claim, "M-SUPPORT-AUDIT", "pass", auditor(), { method });
      const other = desk.line(`It helps a lot [[${a}]].`).handle!;
      desk.verdict(other, "M-SUPPORT-AUDIT", "pass", auditor(), { method: { ...method, call: desk.id() } });
      assert.equal(desk.label(claim), "verified M");
      // The order of the claims is not the order of the verdicts.
      desk.verdict(other, "M-SUPPORT-AUDIT", "pass", actor, { method: how });
      assert.equal(desk.label(claim), "pending", JSON.stringify([actor, how]));
      desk.verdict(claim, "M-SUPPORT-AUDIT", "fail", actor, { method: how });
      assert.deepEqual([desk.label(claim), desk.label(other)], ["rejected M not_supported", "verified M"]);
      desk.verdict(claim, "M-SUPPORT-AUDIT", "inconclusive", auditor(), { method, reason: "timeout" });
      assert.equal(desk.label(claim), "rejected M not_supported", "somebody who cannot be reached is not in office");
      desk.verdict(claim, "M-SUPPORT-AUDIT", "inconclusive", auditor(), { method });
      assert.deepEqual([desk.label(claim), desk.label(other)], ["verified M", "verified M"], "the first one is back");
    }
  });

  test("a decision needs the hash of the version it is about, and a person", () => {
    const { desk, claim } = paraphrase({});
    const { current } = desk.view.claim(claim)!;
    desk.record({ type: "human.decided", actor: PERSON, session: desk.session, data: { decision: "sign", claim: current.claim, version: 1, on: `sha256:${"9".repeat(64)}` } });
    assert.equal(desk.label(claim), "unverified");
    desk.decide(claim, "sign", MODEL);
    assert.equal(desk.label(claim), "unverified");
    desk.decide(claim, "sign");
    assert.equal(desk.label(claim), "verified H");
    desk.decide(claim, "request_revision");
    assert.equal(desk.label(claim), "unverified", "the last decision counts");
  });

  test("access: a registry record never supports a paraphrase, an abstract only if the policy says so", () => {
    for (const [origin, allow, label] of [["registry:metadata", true, "unverified metadata_only"], ["registry:abstract", false, "unverified abstract_only"], ["registry:abstract", true, "verified H"]] as const) {
      const { desk, claim } = paraphrase({ policy: { support: { allow_abstract_support: allow } } }, { origin });
      desk.decide(claim, "sign");
      assert.equal(desk.label(claim), label, `${origin} ${allow}`);
    }
  });

  test("missing source checks leave a claim pending, failed ones reject it, an override lifts one result", () => {
    const quote = (checks: Parameters<Desk["paper"]>[0]["checks"]) => {
      const desk = new Desk();
      const [a] = desk.paper({ text: RESULTS, checks: checks! }) as [Handle];
      return { desk, claim: desk.line(`{q} [[${a} ${WHOLE}]]`).handle! };
    };
    const missing = quote({ "D-RETRACT": null });
    assert.deepEqual([missing.desk.label(missing.claim), missing.desk.status(missing.claim).result.missing], ["pending", ["D-RETRACT"]]);
    const { desk, claim } = quote({ "D-RETRACT": "retracted" });
    assert.equal(desk.label(claim), "rejected D retracted");
    desk.override(claim, "D-ID", "doi:10.1000/dense", "retracted");
    assert.equal(desk.label(claim), "rejected D retracted", "an override of another check");
    desk.override(claim, "D-RETRACT", "doi:10.1000/dense", "offline");
    assert.equal(desk.label(claim), "rejected D retracted", "an override of another result");
    desk.override(claim, "D-RETRACT", "doi:10.1000/dense", "retracted");
    assert.equal(desk.label(claim), "verified D");
    desk.checkSource("doi:10.1000/dense", "D-RETRACT", "withdrawn");
    assert.equal(desk.label(claim), "rejected D withdrawn", "a new result needs a new decision");
  });

  test("a retraction stays in force until a registry reports that it was reversed", () => {
    for (const reason of ["retracted", "withdrawn"] as const) for (const quiet of ["pass", "registries_disagree", "offline", "no_identifier"] as const) {
      const desk = new Desk();
      const [a] = desk.paper({ text: RESULTS }) as [Handle];
      const claim = desk.line(`{q} [[${a} ${WHOLE}]]`).handle!;
      desk.checkSource("doi:10.1000/dense", "D-RETRACT", reason);
      desk.checkSource("doi:10.1000/dense", "D-RETRACT", quiet, undefined, ["concern"]);
      desk.checkSource("doi:10.1000/dense", "D-RETRACT", quiet);
      assert.equal(desk.label(claim), `rejected D ${reason}`, `then ${quiet}`);
      assert.deepEqual(desk.status(claim).flags, []);
      desk.override(claim, "D-RETRACT", "doi:10.1000/dense", reason);
      assert.equal(desk.label(claim), "verified D");
      desk.checkSource("doi:10.1000/dense", "D-RETRACT", quiet);
      assert.equal(desk.label(claim), "verified D", "the person saw the result that is still in force");
      desk.checkSource("doi:10.1000/dense", "D-RETRACT", "reinstated");
      desk.revise(claim, `{q} [[${a} ${WHOLE}]]`);
      assert.equal(desk.label(claim), "verified D");
      desk.checkSource("doi:10.1000/dense", "D-RETRACT", "offline");
      assert.equal(desk.label(claim), "unverified offline", "without a retraction the last result counts");
    }
  });

  test("an override concerns one check of one source, and leaves a signature in force", () => {
    const desk = new Desk();
    const retracted = { "D-RETRACT": "retracted" } as const;
    const [a] = desk.paper({ text: RESULTS, checks: retracted }) as [Handle];
    const [b] = desk.paper({ id: "doi:10.1000/b", text: LIMITS, checks: retracted }) as [Handle];
    const claim = desk.line(`It helps [[${a}]] [[${b}]].`).handle!;
    desk.decide(claim, "sign");
    desk.override(claim, "D-RETRACT", "doi:10.1000/dense", "retracted");
    assert.equal(desk.label(claim), "rejected D retracted", "the other source");
    desk.override(claim, "D-RETRACT", "doi:10.1000/b", "retracted");
    assert.equal(desk.label(claim), "verified H");
    const [c] = desk.paper({ id: "doi:10.1000/c", text: SHORT, checks: { "D-RETRACT": null } }) as [Handle];
    const unchecked = desk.line(`{q} [[${c} "${SHORT}"]]`).handle!;
    desk.override(unchecked, "D-RETRACT", "doi:10.1000/c", "retracted");
    assert.equal(desk.label(unchecked), "pending", "nobody can lift a result that does not exist");
  });

  test("what a snapshot is decides which checks it needs, and the answer about another snapshot does not count", () => {
    const registry = new Desk();
    const [a] = registry.paper({ text: RESULTS, origin: "registry:abstract", checks: { "D-SNAPSHOT-ID": null } }) as [Handle];
    const quote = registry.line(`{q} [[${a} ${WHOLE}]]`).handle!;
    assert.equal(registry.label(quote), "verified D", "the record of a registry is the work by definition");
    registry.checkSource("doi:10.1000/dense", "D-SNAPSHOT-ID", "other_work");
    assert.equal(registry.label(quote), "rejected D other_work", "but a failure counts wherever it comes from");
    const web = new Desk();
    const id = "url:https://example.org/page" as const;
    const [first] = web.paper({ id, origin: "web", text: RESULTS }) as [Handle];
    const [second] = web.paper({ id, origin: "web", text: `They changed it. ${RESULTS}`, checks: { "D-WEB-ID": "redirects_missing" } }) as [Handle];
    const labels = [first, second].map((handle) => web.label(web.line(`{q} [[${handle} ${WHOLE}]]`).handle!));
    assert.deepEqual(labels, ["verified D", "unverified redirects_missing"]);
  });

  test("a result somebody else calls deterministic does not count", () => {
    const { desk, claim } = paraphrase({}, {});
    const { current } = desk.view.claim(claim)!;
    desk.record({ type: "check.recorded", actor: MODEL, session: desk.session, data: { check: desk.id(), target: { claim: current.claim, version: 1 }, code: "D-NUM", algorithm: "D-NUM@1", inputs: [], flags: [], verdict: "fail", reason: "number_missing" } });
    assert.equal(desk.label(claim), "unverified");
    // Nor does it take a flag away, and with it the duty to sign the numbers.
    const own = desk.line("We ran 50 trials.").handle!;
    const { claim: id } = desk.view.claim(own)!.current;
    desk.record({ type: "check.recorded", actor: MODEL, session: desk.session, data: { check: desk.id(), target: { claim: id, version: 1 }, code: "D-NUM-AUTHORIAL", algorithm: "D-NUM-AUTHORIAL@1", inputs: [], flags: [], verdict: "pass" } });
    assert.deepEqual(desk.status(own).flags, ["digits"]);
    assert.deepEqual(claimObligations(desk.view, [desk.status(own)]).map(({ code }) => code), ["unsigned_digits"]);
  });

  test("only the kernel says what a registry said about a source", () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: RESULTS, checks: { "D-RETRACT": "retracted" } }) as [Handle];
    const claim = desk.line(`{q} [[${a} ${WHOLE}]]`).handle!;
    for (const actor of [MODEL, PERSON]) desk.record({ type: "check.recorded", actor, session: desk.session, data: { check: desk.id(), target: { source: "doi:10.1000/dense" }, code: "D-RETRACT", algorithm: "D-RETRACT@1", inputs: [], flags: [], verdict: "pass" } });
    assert.equal(desk.label(claim), "rejected D retracted");
  });

  test("a verdict counts from an auditor or a program, and in the history of the session that gave it", () => {
    const { desk, claim, a } = paraphrase({ auditor: true });
    desk.verdict(claim, "M-SUPPORT-AUDIT", "pass", MODEL);
    desk.verdict(claim, "M-SUPPORT-AUDIT", "pass", { ...auditor(), role: "checker" } as Actor);
    desk.verdict(claim, "M-SUPPORT-AUDIT", "pass", PERSON);
    assert.equal(desk.label(claim), "pending", "nobody audits what he wrote");
    // The same version number of the same claim says something else on another branch.
    const trunk = desk.session;
    const branch = desk.branch();
    desk.revise(claim, `It helps a little [[${a}]].`);
    const { current } = desk.view.claim(claim)!;
    desk.record({ type: "check.recorded", actor: auditor(), doc: desk.ledger.events.at(-1)!.doc, data: { check: desk.id(), target: { claim: current.claim, version: 2 }, code: "M-SUPPORT-AUDIT", algorithm: "support@1", inputs: [], flags: [], verdict: "pass" } });
    desk.session = branch;
    desk.revise(claim, `It solves everything [[${a}]].`);
    assert.equal(desk.label(claim), "pending");
    desk.session = trunk;
    assert.equal(desk.label(claim), "pending", "a result without a session belongs to no version for certain");
    desk.verdict(claim, "M-SUPPORT-AUDIT", "pass", { kind: "tool", name: "minicheck", version: "1" });
    assert.equal(desk.label(claim), "verified M");
  });

  test("a claim that points at something the ledger does not have is pending", () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: RESULTS }) as [Handle];
    const [b] = desk.paper({ id: "doi:10.1000/b", text: LIMITS, checks: { "D-RETRACT": "retracted" } }) as [Handle];
    const claim = desk.line(`It helps [[${a}]] [[${b}]].`).handle!;
    desk.decide(claim, "sign");
    assert.equal(desk.label(claim), "rejected D retracted");
    const events = desk.ledger.events.filter((event) => !(event.type === "snapshot.stored" && event.data.source === "doi:10.1000/b"));
    const statuses = labelClaims(new DocumentView(foldEvents(events, documentState), desk.session, readFrom(desk.blobs)));
    assert.deepEqual(statuses.get(desk.view.claim(claim)!.id)!.result, { label: "pending", missing: ["D-ID", "D-RETRACT", "D-SNAPSHOT-ID"] });
  });

  test("a claim that names no session belongs to no history", () => {
    const { desk, claim } = paraphrase({});
    const events = structuredClone(desk.ledger.events) as LedgerEvent[];
    for (const event of events) if (event.type === "claim.asserted") delete event.session;
    const view = new DocumentView(foldEvents(events, documentState), desk.session, readFrom(desk.blobs));
    assert.equal(view.claims.get(desk.view.claim(claim)!.id), undefined);
  });

  test("a claim that a person decided to retract is in no text, whoever carries it out", () => {
    const { desk, claim } = paraphrase({});
    desk.decide(claim, "sign");
    desk.decide(claim, "retract");
    assert.equal(desk.label(claim), "none");
  });

  test("a merged source is judged as the work it was merged into", () => {
    const desk = new Desk();
    const [a] = desk.paper({ id: "arxiv:2004.04906", text: RESULTS }) as [Handle];
    const claim = desk.line(`{q} [[${a} ${WHOLE}]]`).handle!;
    assert.equal(desk.label(claim), "verified D");
    desk.paper({ id: "doi:10.1000/published", text: "Other text that is long enough to be a fragment of its own, about something else entirely, and with quite a few more words in it.", checks: { "D-RETRACT": "retracted" } });
    desk.record({ type: "source.merged", actor: KERNEL, session: desk.session, data: { from: "arxiv:2004.04906", into: "doi:10.1000/published", reason: "published_version", responses: [] } });
    assert.equal(desk.label(claim), "rejected D retracted");
    const { snapshot } = desk.view.fragment(desk.view.claim(claim)!.current.content.evidence[0]!.fragment)!;
    desk.checkSource("doi:10.1000/published", "D-RETRACT", "reinstated", snapshot);
    assert.equal(desk.label(claim), "verified D", "the check that the file is the preprint still counts");
    // The last result about the file counts, whichever of the two IDs it names.
    for (const [source, reason, label] of [["arxiv:2004.04906", "other_work", "rejected D other_work"], ["doi:10.1000/published", "pass", "verified D"], ["doi:10.1000/published", "other_work", "rejected D other_work"], ["arxiv:2004.04906", "pass", "verified D"]] as const) {
      desk.checkSource(source, "D-SNAPSHOT-ID", reason, snapshot);
      assert.equal(desk.label(claim), label, `${source} ${reason}`);
    }
  });

  test("flags name what a reader should know and never change a label", () => {
    const desk = new Desk();
    const [a] = desk.paper({ id: "url:https://example.org/page", origin: "web", hidden: true, section: "related", structure: { citations: [[0, 3]] }, text: RESULTS }) as [Handle];
    const claim = desk.line(`{q} [[${a} ${WHOLE}]]`).handle!;
    assert.equal(desk.label(claim), "verified D");
    assert.deepEqual(desk.status(claim).flags, ["hidden_text", "intro_or_related", "secondary_citation", "web_source"]);
    const flagsOf = (paper: Partial<Parameters<Desk["paper"]>[0]>, more: (desk: Desk, claim: Handle) => void = () => {}) => {
      const { desk, claim } = paraphrase({ auditor: true }, paper);
      const before = desk.label(claim);
      more(desk, claim);
      assert.equal(desk.label(claim), before);
      return desk.status(claim).flags;
    };
    assert.deepEqual(flagsOf({ origin: "registry:abstract" }), ["abstract_only"]);
    assert.deepEqual(flagsOf({ origin: "registry:metadata" }), ["metadata_only"]);
    const say = (code: "D-RETRACT" | "D-VERSION", reason: CheckReason | "pass", flags: Flag[] = []) => (desk: Desk) => desk.checkSource("doi:10.1000/dense", code, reason, undefined, flags);
    assert.deepEqual(flagsOf({}, say("D-RETRACT", "pass", ["concern", "correction"])), ["concern", "correction"]);
    assert.deepEqual(flagsOf({}, say("D-VERSION", "newer_version")), ["newer_version"]);
    assert.deepEqual(flagsOf({}, say("D-VERSION", "published_version")), ["published_version"]);
    assert.deepEqual(flagsOf({}, say("D-VERSION", "offline")), []);
    assert.deepEqual(flagsOf({}, (desk, claim) => desk.verdict(claim, "M-SUPPORT-CHECK", "pass", undefined, { flags: ["hidden_text"] })), [], "a verdict has none");
  });

  test("the basis of a label changes with everything it rests on", () => {
    const { desk, claim, a } = paraphrase({ auditor: true });
    const seen = new Set([desk.status(claim).basis]);
    const changed = (what: string) => { const { basis } = desk.status(claim); assert.ok(!seen.has(basis), what); seen.add(basis); };
    desk.verdict(claim, "M-SUPPORT-AUDIT", "inconclusive");
    changed("a verdict");
    desk.decide(claim, "accept_unverified");
    changed("a decision");
    desk.revise(claim, `It helps now [[${a}]].`);
    changed("a version");
    const { basis } = desk.status(claim);
    desk.line("Unrelated.");
    assert.equal(desk.status(claim).basis, basis);
    // The premise stays verified, but for another reason.
    const inference = desk.line(`{i ${claim}} So it goes.`).handle!;
    desk.verdict(claim, "M-SUPPORT-AUDIT", "pass");
    const before = desk.status(inference);
    desk.decide(claim, "sign");
    const after = desk.status(inference);
    assert.deepEqual([before.premises, after.premises], [["verified"], ["verified"]]);
    assert.notEqual(after.basis, before.basis, "what a premise rests on");
  });
});

describe("later changes", () => {
  test("a person extends the glossary: the checks of numbers run again", () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: RESULTS }) as [Handle];
    const claim = desk.line(`It beats GPT-4 and GPT-4-based tools [[${a}]].`).handle!;
    assert.equal(desk.label(claim), "rejected D number_missing");
    desk.retract(desk.write(`It beats GPT-4 [[${a}]].`, { section: "gone", title: "Outcomes" }).lines[1]!.handle!);
    for (const actor of [MODEL, KERNEL]) desk.record({ type: "glossary.updated", actor, data: { added: ["GPT-4"], removed: [] } });
    assert.deepEqual(recheckClaims(desk, { session: desk.session }), [], "only a person knows which digits are a name");
    desk.record({ type: "glossary.updated", actor: PERSON, data: { added: ["GPT-4"], removed: [] } });
    const from = desk.ledger.events.length;
    assert.equal(recheckClaims(desk, { session: desk.session }).length, 3);
    assert.deepEqual(desk.ledger.events.slice(from).map((event) => event.type === "check.recorded" && event.data.code), ["D-NUM-AUTHORIAL", "D-NUM", "D-NUM-AUTHORIAL"], "those of the titles, too, and not that of a retracted claim");
    assert.equal(desk.label(claim), "unverified");
    assert.equal(problemOf(desk.line(`It beats GPT-4.5 [[${a}]].`)), "D-NUM number_missing", "the term is a whole one");
    assert.equal(problemOf(desk.line(`It beats gpt-4 [[${a}]].`)), "D-NUM number_missing", "and case matters");
  });

  test("a result that another glossary led to does not count, until the check has run again", () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: RESULTS }) as [Handle];
    const glossary = (added: string[], removed: string[]) => desk.record({ type: "glossary.updated", actor: PERSON, data: { added, removed } });
    glossary(["GPT-4"], []);
    const [, bound, own] = desk.write(`It beats GPT-4 [[${a}]].\nWe compare GPT-4 with others.`).lines.map(({ handle }) => handle!) as [Handle, Handle, Handle];
    desk.decide(bound, "sign");
    const labels = () => [bound, own].map((claim) => desk.label(claim));
    const recheck = () => { const from = desk.ledger.events.length; recheckClaims(desk, { session: desk.session }); return desk.ledger.events.slice(from).map((event) => (event.type === "check.recorded" ? event.data.code : event.type)); };
    assert.deepEqual(labels(), ["verified H", "authorial"]);
    assert.deepEqual(recheck(), []);
    glossary([], ["GPT-4"]);
    assert.deepEqual(labels(), ["pending", "pending"]);
    assert.deepEqual([bound, own].map((claim) => desk.status(claim).result.missing), [["D-NUM"], ["D-NUM-AUTHORIAL"]]);
    // The title of the section has no digits, but its result rests on the old glossary, too.
    assert.deepEqual(recheck(), ["D-NUM-AUTHORIAL", "D-NUM", "D-NUM-AUTHORIAL", "D-NUM-RUN"]);
    assert.deepEqual([...labels(), desk.status(own).flags], ["rejected D number_missing", "authorial", ["digits"]]);
    glossary(["GPT-4"], []);
    assert.deepEqual([...recheck(), ...labels(), desk.status(own).flags], ["D-NUM-AUTHORIAL", "D-NUM", "D-NUM-AUTHORIAL", "verified H", "authorial", []]);
  });

  test("a result that other limits led to does not count in a session under new ones", () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: RESULTS }) as [Handle];
    const claim = desk.line(`{q} [[${a} ${WHOLE}]]`).handle!;
    const { policy, policyHash } = desk.view;
    const strict = { ...policy, release: { ...policy.release, max_quote_chars: 20 } };
    desk.record({ type: "policy.recorded", actor: KERNEL, data: { hash: hashJson(strict), policy: strict } });
    assert.equal(desk.label(claim), "verified D", "the session keeps the policy it began with");
    desk.continue(null, undefined, hashJson(strict));
    assert.equal(desk.label(claim), "pending");
    recheckClaims(desk, { session: desk.session });
    assert.equal(desk.label(claim), "rejected D quote_too_long");
    desk.continue(null, undefined, policyHash);
    assert.equal(desk.label(claim), "verified D");
  });

  test("a term without a letter is no name, so it hides no number", () => {
    const desk = new Desk({ policy: { numbers: { glossary: ["43", "BM25"] } } });
    const [a] = desk.paper({ text: RESULTS }) as [Handle];
    desk.record({ type: "glossary.updated", actor: PERSON, data: { added: ["42", "9.5%", "2020", "GPT-4"], removed: [] } });
    assert.deepEqual(desk.view.glossary, ["BM25", "GPT-4"]);
    for (const number of ["42", "43", "9.5%"]) assert.equal(problemOf(desk.line(`It gains ${number} [[${a}]].`)), "D-NUM number_missing", number);
  });

  test("an escalated claim waits for the answer", () => {
    const desk = new Desk();
    const claim = desk.line("Should we say this?").handle!;
    const { escalation } = escalateClaim(desk, { session: desk.session, actor: MODEL, claim, kind: "question", message: "Is this in scope?", options: ["yes", "no"] });
    assert.equal(desk.view.claim(claim)!.state, "escalated");
    assert.deepEqual(desk.ledger.events.flatMap((event) => (event.type === "escalation.raised" ? event.data.options.map((option) => desk.blobs.getText(option)) : [])), ["yes", "no"]);
    desk.record({ type: "escalation.answered", actor: PERSON, session: desk.session, data: { escalation, answer: desk.blobs.put("yes", { class: "chat" }), option: 0 } });
    assert.equal(desk.view.claim(claim)!.state, "active");
  });

  test("a section that is written again retracts every claim once, and takes no title from the retracted", () => {
    const desk = new Desk();
    const [, first] = desk.write("One.\nTwo.", { section: "again", title: "Again" }).lines.map(({ handle }) => handle!) as [Handle, Handle];
    desk.retract(first);
    desk.write("Three.", { section: "again", title: "Changed" });
    const report = desk.write("Four.", { section: "again", title: "Again" });
    assert.deepEqual(report.lines.map(({ line }) => line), [0, 1], "a new title, although it reads like the first one");
    const retracted = desk.ledger.events.flatMap((event) => (event.type === "claim.retracted" ? [event.data.claim] : []));
    assert.deepEqual([retracted.length, new Set(retracted).size], [5, 5], "two titles and three lines");
  });

  test("a number that its source has with another unit, or without one, says so", () => {
    const desk = new Desk();
    const [source] = desk.paper({ text: "It wins by 9% in top-20 accuracy, needs 3 ms and 40 GB, and was run 5 times on 12 machines in 2019." }) as [Handle];
    const flagsOf = (line: string) => desk.status(desk.line(`${line} [[${source}]].`).handle!).flags;
    for (const line of ["It wins 20% more often", "The study had 9 people", "It took 12 hours"]) assert.deepEqual(flagsOf(line), ["unit_differs"], line);
    for (const line of ["It wins by 9 percent", "It wins by 9 points", "It wins by nine percentage points in top-20 accuracy", "It needs 3 ms and 40 GB", "It was run 5 times on 12 machines", "The run of 2019 was the last", "It needs [[SRC = \"40 GB\"]] of memory".replace("SRC", source)]) assert.deepEqual(flagsOf(line), [], line);
    assert.equal(desk.label(desk.line(`It wins 20% more often [[${source}]].`).handle!), "unverified", "it is a hint, and changes no label");
  });

  test("a revision a person asked for is marked", () => {
    const desk = new Desk();
    const claim = desk.line("A statement.").handle!;
    desk.decide(claim, "request_revision");
    desk.decide(claim, "sign");
    desk.revise(claim, "A better statement.");
    assert.deepEqual(desk.status(claim).flags, ["post_audit_revision"], "whatever else was decided about that version");
    desk.revise(claim, "The best statement.");
    assert.deepEqual(desk.status(claim).flags, []);
  });

  test("a statement of the author names no work, but the title, a topic and a claim with a citation may", () => {
    const desk = new Desk({ title: "A 2024 survey of dense retrieval" });
    const [handle] = desk.paper({ text: "In 2019 the dense retriever of this paper beat every other one that was tried on all of the data sets." }) as [Handle];
    assert.equal(problemOf(desk.line("A 2019 survey says the same.")), "D-LINT-CITE citation_like");
    assert.equal(problemOf(desk.line(`A 2019 survey says the same [[${handle}]].`)), "ok");
    assert.equal(problemOf(desk.line(`{n ${desk.search("dense retrieval survey 2019")}} a 2019 survey of dense retrieval`)), "ok");
    assert.equal(documentModel(desk.view).title, "A 2024 survey of dense retrieval");
  });

  test("a number is looked up in every output of the runs that this history had before the statement", () => {
    const desk = new Desk();
    const work = (text: string) => desk.blobs.put(text, { class: "work" });
    const ran = (stdout: string, changed: EventData<"exec.completed">["changed"] = [], session = desk.session): Ulid => {
      const run = desk.id();
      desk.record({ type: "exec.completed", actor: KERNEL, session, data: { run, after: work("[]"), changed, exit: 0, timedOut: false, durationMs: 5, stdout: work(stdout), stderr: work(""), truncated: false } });
      return run;
    };
    const table = work("a,0.731");
    const run = ran("done", [{ path: "gone.csv", before: table, after: null }, { path: "mean.csv", before: null, after: table }]);
    const later = desk.id();
    desk.start(later, { session: desk.session, seq: desk.ledger.head.seq });
    ran("0.731", [], later);
    const { handle } = desk.line("The mean was 0.731.");
    const { current } = desk.view.claim(handle!)!;
    ran("0.731 again");
    const runs = checkClaim(desk.view, current).find(({ code }) => code === "D-NUM-RUN")!.runs;
    assert.deepEqual(runs, [{ exec: run, blob: table.sha256, offset: 2 }], "neither the run of the other session nor the later one");
    ran(`${" ".repeat(4_000_000)}0.5`);
    const other = desk.line("The mean was 0.5.").handle!;
    assert.equal("runs" in desk.view.checksOf(desk.view.claim(other)!.current, "D-NUM-RUN")[0]!.data, false, "nobody waits for megabytes to be searched");
    writeFileSync(desk.blobs.path(table.sha256), "damaged, and longer than a salt");
    assert.throws(() => desk.line("The mean was 0.9."), { code: "corrupt" });
  });

  test("each kind of claim gets its own checks, and every result says no more than it has to", () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: RESULTS }) as [Handle];
    const quoted = desk.line(`{q} [[${a} ${WHOLE}]]`).handle!;
    const text = ["D-KIND", "D-LINT-CITE", "D-LINT-QUOTE", "D-GLYPH"];
    const bound = ["D-HANDLE", "D-READ-ORDER", "D-NUM", ...text];
    const sourced = ["D-MOVE", "D-QUOTE-LEN", "D-ANCHOR", "D-EVIDENCE-SECTION", "D-ACCESS", "D-SECONDARY", "D-SECTION", ...bound];
    const cases: [string, string[]][] = [
      [`{q} [[${a} ${WHOLE}]]`, sourced], [`It helps [[${a}]].`, sourced], [`{i ${quoted}} So it helps.`, bound],
      [`{n ${desk.search("trials of retrieval")}} trials of retrieval`, bound], ["We think so.", [...text, "D-NUM-AUTHORIAL"]], ["We ran 5 trials.", [...text, "D-NUM-AUTHORIAL", "D-NUM-RUN"]],
    ];
    for (const [line, codes] of cases) {
      const { handle } = desk.line(line);
      const { current } = desk.view.claim(handle!)!;
      assert.deepEqual(desk.view.checksOf(current).map(({ data }) => data.code).sort(), [...codes].sort(), line);
      const results = checkClaim(desk.view, current);
      assert.deepEqual(results, JSON.parse(JSON.stringify(results)), "no key without a value");
      const { sha256 } = desk.blobs.put(RESULTS, { class: "source_text", sources: ["doi:10.1000/dense"] });
      assert.deepEqual(results.flatMap(({ code, inputs }) => inputs.map((input) => [code, input.sha256])), codes === sourced ? [["D-ANCHOR", sha256]] : [], "the text that somebody needs to repeat the check");
    }
  });

  test("a problem names the place and the way out", () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: RESULTS }) as [Handle];
    const premise = desk.line(`{q} [[${a} ${WHOLE}]]`).handle!;
    const search = desk.search("trials of retrieval");
    const cases: [string, RegExp][] = [
      [`{q} [[${a} "outperforms a weak system"]]`, /^"outperforms a weak system" is not in the fragment\. Copy the words exactly/],
      [`{q} [[${a} "outperforms a strong Lucene-BM25 system"]]`, /^"outperforms a strong Lucene-BM25 system" is not certainly made of whole sentences of the source\. Quote from the beginning of a sentence to its full stop, or paraphrase/],
      [`{q} It is untrue: [[${a} ${WHOLE}]]`, /^Nobody checks what stands around a quotation, .* a line without \{q\}: It is untrue:$/],
      [`{q} [[${a} "outperforms a strong" … "system that nobody knows"]]`, /^"outperforms a strong … system that nobody knows" is not in the fragment\./],
      [`It gains [[${a} = "20%"]].`, /^"20%" is not in the fragment/],
      [`It gains [[${a} = "9%-19%"]] \u{1F642} here.`, /^"U\+1F642" at character 17: /],
      [`It gains \u2713 [[${a}]].`, /^"U\+2713" at character 10: this looks like a mark of the kernel/], [`It gains, see www.example.org [[${a}]].`, /^"www\.[a-z.]*" at character 15: this looks like a citation/],
      [`It gains 7% [[${a}]].`, /^"7%" is not in the cited fragments\./], [`{i ${premise}} So it gains 7%.`, /^"7%" is not in the evidence of the premises\./],
      [`{n ${search}} trials with 7 people`, /^"7" is not in the queries of the named searches\./],
      ["We ran 5 trials of 3.", /^A person has to sign the numbers in this statement: "5", "3"\.$/],
    ];
    for (const [line, detail] of cases) assert.match(desk.line(line).problems[0]?.detail ?? "", detail, line);
  });

  test("a statement of absence may use the numbers of its queries, and only those", () => {
    const desk = new Desk();
    const [first, second] = [desk.search("trials with 42 people"), desk.search("trials of 9% saline")];
    assert.equal(problemOf(desk.line(`{n ${first}} trials with 42 people`)), "ok");
    assert.equal(problemOf(desk.line(`{n ${first},${second}} trials with 42 people and 9% saline`)), "ok");
    assert.equal(problemOf(desk.line(`{n ${second}} trials with 42 people`)), "D-NUM number_missing");
    assert.equal(problemOf(desk.line(`{n ${second}} trials of 9 ms`)), "D-NUM unit_conflict");
  });

  test("one fragment of the reference list is enough to refuse a claim", () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: RESULTS }) as [Handle];
    const [b] = desk.paper({ id: "doi:10.1000/b", text: LIMITS, section: "references" }) as [Handle];
    assert.equal(problemOf(desk.line(`It helps [[${a}]] [[${b}]].`)), "D-EVIDENCE-SECTION reference_list");
  });

  test("without its text nothing can be quoted from a source, and what was checked before stays checked", () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: RESULTS }) as [Handle];
    const kept = desk.line(`{q} [[${a} ${WHOLE}]]`).handle!;
    rmSync(desk.blobs.path(desk.blobs.put(RESULTS, { class: "source_text", sources: ["doi:10.1000/dense"] }).sha256));
    for (const line of [`{q} [[${a} "holds for it in every one"]]`, `It gains [[${a} = "9%-19%"]].`, `It helps [[${a} "holds for it in every one"]].`]) {
      const { accepted, problems } = desk.write(line, { mode: "append" }).lines.at(-1)!;
      assert.deepEqual([accepted, problems.map(({ code, reason }) => `${code} ${reason}`)], [false, ["D-ANCHOR text_unavailable"]], line);
    }
    assert.deepEqual(checkClaim(desk.view, desk.view.claim(kept)!.current).flatMap(({ code, verdict, reason }) => (reason ? [[code, verdict, reason]] : [])), [["D-ANCHOR", "inconclusive", "text_unavailable"]]);
    const typed = desk.line(`It gains 9%-19% [[${a}]].`);
    assert.equal(problemOf(typed), "ok", "the numbers of the fragment are recorded");
    assert.equal(problemOf(desk.line(`It gains 21% [[${a}]].`)), "D-NUM number_missing");
    assert.deepEqual(recheckClaims(desk, { session: desk.session }), []);
    assert.equal(desk.label(kept), "verified D");
  });

  test("the output of a run is read once per command, however many numbers are looked up in it", () => {
    const desk = new Desk();
    const stdout = desk.blobs.put("step 1: 0.5, 0.731; step 2: 0.731, 0.5", { class: "work" });
    desk.record({ type: "exec.completed", actor: KERNEL, session: desk.session, data: { run: desk.id(), after: stdout, changed: [], exit: 0, timedOut: false, durationMs: 5, stdout, stderr: stdout, truncated: false } });
    const read = desk.blobs.getText.bind(desk.blobs);
    let reads = 0;
    desk.blobs.getText = (blob) => { if (blob.sha256 === stdout.sha256) reads++; return read(blob); };
    const { lines } = desk.write("The mean was 0.731 and not 0.5 or 0.9.\nIt was 0.731.\nIt was 0.9.");
    assert.equal(reads, 1);
    const offsets = lines.slice(1).map(({ handle }) => desk.view.checksOf(desk.view.claim(handle!)!.current, "D-NUM-RUN")[0]!.data.runs?.map(({ offset }) => offset));
    assert.deepEqual(offsets, [[8], [13], undefined], "the first place of any of the numbers");
    recheckClaims(desk, { session: desk.session });
    assert.equal(reads, 2);
  });

  test("a part of a sentence that an older kernel let pass is rejected as soon as the claims are checked again", () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: RESULTS }) as [Handle];
    const claim = desk.line(`{q} [[${a} ${WHOLE}]]`).handle!;
    const { current, id } = desk.view.claim(claim)!;
    const words = "outperforms a strong Lucene-BM25 system";
    const start = [...RESULTS.slice(0, RESULTS.indexOf(words))].length;
    const [evidence] = current.content.evidence;
    const cut = { ...evidence!, id: desk.id(), anchor: { exact: words }, quote: words, span: { start, end: start + words.length } };
    const content = { ...current.content, cm: `{q} [[${a} "${words}"]]`, ir: [{ t: "quote" as const, evidence: cut.id }], evidence: [cut] };
    desk.record({ type: "claim.revised", actor: MODEL, session: desk.session, data: { claim: id, version: 2, ...content, postAudit: false } });
    for (const { data } of desk.view.checksOf(current)) desk.record({ type: "check.recorded", actor: KERNEL, session: desk.session, data: { ...data, check: desk.id(), target: { claim: id, version: 2 } } });
    assert.equal(desk.label(claim), "verified D");
    recheckClaims(desk, { session: desk.session });
    assert.equal(desk.label(claim), "rejected D cut_sentence");
  });

  test("nothing is quoted from the record of a registry, whether its text is at hand or not", () => {
    const desk = new Desk();
    const title = "Dense retrieval wins on every question.";
    const [record] = desk.paper({ text: title, origin: "registry:metadata" }) as [Handle];
    assert.equal(problemOf(desk.line(`{q} [[${record} "${title}"]]`)), "D-ANCHOR cut_sentence");
    rmSync(desk.blobs.path(desk.blobs.put(title, { class: "source_text", sources: ["doi:10.1000/dense"] }).sha256));
    assert.equal(problemOf(desk.line(`{q} [[${record} "${title}"]]`)), "D-ANCHOR cut_sentence");
  });

  test("a quotation that points back keeps its label and says so, whether its text is at hand or not", () => {
    const desk = new Desk();
    const text = "The sparse retriever was tuned on the test. It outperforms all others for that reason alone. In this paper we say why.";
    const [passage] = desk.paper({ text }) as [Handle];
    const [back, own] = ["It outperforms all others for that reason alone.", "In this paper we say why."].map((words) => desk.line(`{q} [[${passage} "${words}"]]`).handle!) as [Handle, Handle];
    const paraphrase = desk.line(`It wins for a bad reason [[${passage} "It outperforms all others"]].`).handle!;
    const shown = () => [back, own, paraphrase].map((claim) => [desk.label(claim), ...desk.status(claim).flags]);
    const expected = [["verified D", "points_back"], ["verified D"], ["unverified"]];
    assert.deepEqual(shown(), expected, "a paraphrase says itself what it means");
    rmSync(desk.blobs.path(desk.blobs.put(text, { class: "source_text", sources: ["doi:10.1000/dense"] }).sha256));
    assert.deepEqual([back, own].map((claim) => checkClaim(desk.view, desk.view.claim(claim)!.current).find(({ code }) => code === "D-ANCHOR")!.flags), [["points_back"], []]);
  });

  test("nothing stands around a quotation in any language, not even the names of its authors", () => {
    for (const language of ["de", "en"]) {
      const desk = new Desk({ language });
      const [a] = desk.paper({ text: RESULTS }) as [Handle];
      const quoted = (before: string, after = "") => desk.line(`{q} ${before} [[${a} ${WHOLE}]]${after}`);
      assert.deepEqual(["", "."].map((after) => problemOf(quoted("", after))), ["ok", "ok"]);
      for (const [before, after] of [["Karpukhin:"], ["In"], ["They report that"], ["."], ["", ", they say."], ["", " Never."], ["", "?"]] as const) {
        const report = quoted(before, after);
        assert.equal(problemOf(report), "D-KIND malformed_line", `${before} … ${after}`);
        assert.ok(report.problems[0]!.detail!.endsWith(`: ${(before || after!).trim()}`), report.problems[0]!.detail);
      }
    }
  });

  test("other languages: numbers are compared, number words are reported as unchecked", () => {
    const desk = new Desk({ language: "de" });
    const [a] = desk.paper({ text: RESULTS }) as [Handle];
    const claim = desk.line(`Zwölf Prozent, genau 19% [[${a}]].`);
    assert.equal(problemOf(claim), "ok");
    assert.deepEqual(desk.status(claim.handle!).flags, ["numerals_unchecked"]);
    assert.deepEqual(desk.status(desk.line("Wir haben 50 Versuche gemacht.").handle!).flags, ["digits", "numerals_unchecked"]);
    assert.equal(problemOf(desk.line(`Genau 21% [[${a}]].`)), "D-NUM number_missing");
  });
});
