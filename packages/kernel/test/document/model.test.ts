// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { EventData, Handle, LedgerEvent } from "@keraia/schema";
import { foldEvents } from "../../src/core/index.ts";
import { type ClaimModel, type DocumentModel, DocumentView, documentModel, documentState, readFrom, searchAccount } from "../../src/document/index.ts";
import { Desk, KERNEL, MODEL, PERSON } from "./support/desk.ts";
import { RESULTS, example } from "./support/example.ts";

const allOf = ({ sections }: DocumentModel): ClaimModel[] => sections.flatMap(({ heading, paragraphs }) => [heading, ...paragraphs.flat()]);
const textOf = ({ runs }: ClaimModel): string => runs.map((run) => ("text" in run ? run.text : `<${run.sources.map((source) => source.slice(-1)).join()}>`)).join("");
/** The model of a history that is not the one in the ledger. */
const modelOf = (desk: Desk, events: readonly LedgerEvent[]) => documentModel(new DocumentView(foldEvents(events, documentState), desk.session, readFrom(desk.blobs)));

describe("the document as data", () => {
  const { desk, claims } = example();
  desk.revise(claims.authorial, "We think that it matters.", PERSON);
  const model = documentModel(desk.view);

  test("every claim says who wrote it, where it is shown and what it rests on", () => {
    const [results, limits] = model.sections.map(({ heading }) => heading.handle);
    assert.deepEqual(allOf(model).map(({ handle, kind, label, human, review, clean, premises }) => [handle, kind, label, human, review, clean, premises]), [
      [results, "authorial", "authorial", false, true, true, []],
      [claims.quote, "quote", "verified", false, true, true, []],
      [claims.value, "paraphrase", "verified", false, true, true, []],
      [claims.refuted, "paraphrase", "rejected", false, false, false, []],
      [claims.typed, "paraphrase", "rejected", false, false, false, []],
      [claims.authorial, "authorial", "authorial", true, true, true, []],
      [claims.absence, "absence", "verified", false, true, true, []],
      [claims.waiting, "paraphrase", "unverified", false, true, false, []],
      [limits, "authorial", "authorial", false, true, true, []],
      [claims.inference, "inference", "accepted_unverified", false, true, true, [claims.quote]],
    ]);
    assert.deepEqual(model.summary, { verified: 3, authorial: 3, accepted_unverified: 1, unverified: 1, pending: 0, rejected: 2 });
  });

  test("evidence is numbered by its first use in a claim that is shown, and lists every such use with its words", () => {
    assert.deepEqual(model.evidence.map(({ n, source, uses }) => [n, source, uses.map(({ claim, relation, words }) => [claim, relation, words])]), [
      [1, "doi:10.1000/dense", [[claims.quote, "quotes", RESULTS], [claims.value, "value", "9%-19%"], [claims.value, "supportedBy", undefined]]],
      [2, "doi:10.1000/closed", [[claims.value, "supportedBy", "nothing of its text may be passed on"], [claims.waiting, "supportedBy", undefined]]],
    ]);
    assert.deepEqual(model.sources, ["doi:10.1000/dense", "doi:10.1000/closed"]);
  });

  test("the words of evidence are one stretch of the source, with what stands between two parts of an anchor", () => {
    const desk = new Desk();
    const [handle] = desk.paper({ text: "The method does not help on the news questions, where it takes 5 ms at first, and later it takes 5 ms again, as we show in the table of the appendix." }) as [Handle];
    const wordsOf = (line: string) => { desk.write(line); return documentModel(desk.view).evidence[0]!.uses.map(({ words }) => words); };
    assert.deepEqual(wordsOf(`The method helps with news [[${handle} "The method does" \u2026 "help on the news questions"]].`), ["The method does not help on the news questions"], "nobody can hide the word that turns it round");
    assert.deepEqual(wordsOf(`It takes [[${handle} = "5 ms" in "later it takes 5 ms again"]].`), ["later it takes 5 ms again"], "of a number that stands there twice the words around it");
    assert.deepEqual(wordsOf(`It takes [[${handle} = "5 ms" in "The method does" \u2026 "5 ms at first"]].`), ["5 ms"], "but not two parts of them");
  });

  test("citations side by side become one, and each work stands in it once", () => {
    const desk = new Desk();
    const paper = (name: string) => desk.paper({ id: `doi:10.1000/${name}`, text: `The dense retriever of the paper ${name} beats the other one by 9% on all of the data sets that were tried.` })[0]!;
    const [a, b] = [paper("a"), paper("b")];
    for (const [line, text, markers] of [
      [`It helps [[${a}]][[${b}]].`, "It helps <a,b>.", 2], [`It helps [[${a}]] [[${b}]] [[${a}]].`, "It helps <a,b>.", 3], [`It helps [[${a}]] and [[${b}]] helps.`, "It helps <a> and <b> helps.", 2],
      // A number is cited next to it, unless the sentence cites the same work further on.
      [`It gains [[${a} = "9%"]] here.`, "It gains 9%<a> here.", 1], [`It gains [[${a} = "9%"]] [[${a}]].`, "It gains 9% <a>.", 1], [`It gains [[${a} = "9%"]][[${a}]].`, "It gains 9%<a>.", 1], [`It gains [[${a} = "9%"]] [[${b}]].`, "It gains 9%<a,b>.", 2],
      [`It gains [[${b} = "9%"]] here [[${a}]] and there [[${b}]].`, "It gains 9% here <a> and there <b>.", 2],
    ] as const) {
      const { handle } = desk.line(line);
      const claim = allOf(documentModel(desk.view)).find((claim) => claim.handle === handle)!;
      assert.deepEqual([textOf(claim), claim.runs.flatMap((run) => (run.t === "cite" ? run.evidence : [])).length], [text, markers], line);
    }
  });

  test("the sentences of a paragraph stand in the order of their places, not of the ledger", () => {
    const desk = new Desk();
    const [, first, second] = desk.write("First.\nSecond.").lines.map(({ handle }) => handle!) as [Handle, Handle, Handle];
    desk.retract(first);
    const { data } = desk.ledger.events.findLast((event): event is LedgerEvent<"claim.asserted"> => event.type === "claim.asserted")!;
    const late = desk.id();
    const handle = desk.handles.next("c");
    desk.record(
      { type: "handle.issued", actor: MODEL, session: desk.session, data: { handle, document: "review", target: { kind: "claim", claim: late } } },
      { type: "claim.asserted", actor: MODEL, session: desk.session, data: { ...data, claim: late, paragraph: 0, ord: 0 } },
    );
    assert.deepEqual(documentModel(desk.view).sections[0]!.paragraphs.map((claims) => claims.map((claim) => claim.handle)), [[handle, second]]);
    for (const claim of [handle, second]) desk.retract(claim);
    assert.deepEqual(documentModel(desk.view).sections.map(({ heading, paragraphs }) => [textOf(heading), paragraphs]), [["Results", []]], "a section keeps its title when its last sentence goes");
  });

  test("what the ledger does not hold is left out, and stops nobody", () => {
    const events = desk.ledger.events;
    const without = (isGone: (event: LedgerEvent) => boolean) => modelOf(desk, events.filter((event) => !isGone(event)));
    const [, closed] = desk.view.state.fragments.values();
    const unread = without((event) => event.type === "fragments.segmented" && event.data.snapshot === closed!.snapshot);
    assert.deepEqual(unread.evidence.map(({ source }) => source), ["doi:10.1000/dense"]);
    assert.equal(textOf(allOf(unread).find(({ handle }) => handle === claims.waiting)!), "It vanishes at scale .");
    const bare = modelOf(desk, events.map((event) => (event.type === "claim.asserted" && event.data.kind === "quote" ? { ...event, data: { ...event.data, evidence: [] } } : event) as LedgerEvent));
    assert.equal(textOf(allOf(bare).find(({ handle }) => handle === claims.quote)!), "", "without its evidence a quotation has no words");
    assert.throws(() => without((event) => event.type === "claim.asserted" && event.data.slot === "heading"), /has claims but no title/);
    const unnamed = without((event) => event.type === "handle.issued" && event.data.handle === claims.quote);
    assert.deepEqual(allOf(unnamed).at(-1)!.premises, ["c:00000"]);
    const unsearched = without((event) => event.type === "search.performed");
    assert.equal(allOf(unsearched).length, allOf(model).length, "a build repeats the checks first, and they reject a claim about an unknown search");
  });
});

describe("the account of a search", () => {
  const desk = new Desk();
  const searched = (day: string, facts: Pick<EventData<"search.performed">, "query" | "registries" | "filters">, results: Record<string, [count: number, ...ids: string[]]>): Handle => {
    const trace = desk.id();
    const [event] = desk.record({ type: "search.performed", actor: KERNEL, session: desk.session, data: { trace, ...facts, results: Object.entries(results).map(([registry, [count, ...ids]]) => ({ registry, count, ids })), responses: [] } });
    days.set(event!.seq, day);
    return desk.show({ kind: "search", trace }, "q");
  };
  const days = new Map<number, string>();
  const chemistry = { query: "retrieval for chemistry", filters: { year: "2019-2021", type: "article" } };
  const [one, two, three, alone, four, five] = [
    searched("2026-12-05", { ...chemistry, registries: ["openalex", "dblp", "mylib"] }, { openalex: [3, "W1", "W2"], mylib: [0] }),
    searched("2026-12-03", { query: "dense retrieval", filters: {}, registries: ["openalex", "dblp"] }, { dblp: [5, "W1", "W3"] }),
    // The same again, but for a blank and fewer records. Nothing of it counts twice, and nothing makes the first search smaller.
    searched("2026-12-04", { ...chemistry, query: "retrieval  for chemistry", registries: ["openalex"] }, { openalex: [3, "W1"] }),
    searched("2026-12-06", { query: "retrieval", filters: {}, registries: ["semantic_scholar"] }, { semantic_scholar: [1, "W9"] }),
    searched("2026-12-03", { query: "dense retrieval", filters: chemistry.filters, registries: ["openalex"] }, { openalex: [1, "W1"] }),
    searched("2026-12-04", { query: chemistry.query, filters: {}, registries: ["openalex", "arxiv"] }, { openalex: [1, "W1"] }),
  ];
  const several = desk.line(`{n ${one},${two},${three}} chemistry exams`).handle!;
  const single = desk.line(`{n ${alone}} chemistry exams`).handle!;
  const alike = desk.line(`{n ${two},${four},${five},${three}} chemistry exams`).handle!;
  const dated = desk.ledger.events.map((event) => (days.has(event.seq) ? { ...event, ts: `${days.get(event.seq)}T10:00:00.000Z` } : event)) as LedgerEvent[];
  const model = modelOf(desk, dated);
  const claim = (handle: Handle) => allOf(model).find((claim) => claim.handle === handle)!;

  test("says of every query who answered and who did not, on which days, with which limits and how much", () => {
    assert.equal(textOf(claim(several)), "A search of OpenAlex and mylib between 2026-12-04 and 2026-12-05 with the query \u201cretrieval for chemistry\u201d (limited to type: article, year: 2019-2021) reported 3 records and returned 2 of them; DBLP did not answer. A search of DBLP on 2026-12-03 with the query \u201cdense retrieval\u201d reported 5 records and returned 2 of them; OpenAlex did not answer. None of the returned records was judged by the agent to match: chemistry exams.");
    assert.equal(textOf(claim(single)), "A search of Semantic Scholar on 2026-12-06 with the query \u201cretrieval\u201d reported 1 record and returned 1 of them. None of the returned records was judged by the agent to match: chemistry exams.");
    assert.deepEqual(textOf(claim(alike)).match(/(?<=with the query ).*?(?= reported)/g), [
      "\u201cdense retrieval\u201d", "\u201cdense retrieval\u201d (limited to type: article, year: 2019-2021)", "\u201cretrieval for chemistry\u201d", "\u201cretrieval  for chemistry\u201d (limited to type: article, year: 2019-2021)",
    ], "a query with other limits is another query, in the order in which the claim names them");
    const typed = claim(several).runs.flatMap((run) => (run.t === "text" || run.t === "query" ? [`${run.t}: ${run.text}`] : []));
    assert.deepEqual(typed, ["query: retrieval for chemistry", "query: type: article, year: 2019-2021", "query: dense retrieval", "text: chemistry exams"], "these words are the agent's, all others the kernel's");
  });

  test("counts searches by registry, works once however often they were shown, and the best text that was read of each", () => {
    const text = "The dense retriever of this paper beats every other one that was tried on all of the data sets in this study.";
    desk.paper({ id: "doi:10.1000/a", text: `${text} In short.`, origin: "registry:abstract" });
    desk.paper({ id: "doi:10.1000/a", text });
    desk.paper({ id: "doi:10.1000/a", text: `${text} Again in short.`, origin: "registry:abstract" });
    desk.paper({ id: "doi:10.1000/b", text: `${text} It is so.`, origin: "registry:abstract" });
    const [cited] = desk.paper({ id: "doi:10.1000/c", text: `${text} It is.`, origin: "registry:metadata" }) as [Handle];
    for (const id of ["doi:10.1000/a", "doi:10.1000/b", "doi:10.1000/b", "arxiv:2004.04906"] as const) desk.show({ kind: "work", id }, "s");
    desk.record({ type: "source.merged", actor: KERNEL, session: desk.session, data: { from: "arxiv:2004.04906", into: "doi:10.1000/b", reason: "published_version", responses: [] } });
    desk.line(`It helps [[${cited}]].`);
    assert.deepEqual(searchAccount(documentModel(desk.view)), {
      registries: [{ registry: "dblp", searches: 1, reported: 5, returned: 2 }, { registry: "mylib", searches: 1, reported: 0, returned: 0 }, { registry: "openalex", searches: 4, reported: 8, returned: 2 }, { registry: "semantic_scholar", searches: 1, reported: 1, returned: 1 }],
      unanswered: ["arxiv", "dblp", "openalex"], candidates: 2, read: { full_text: 1, abstract: 1, metadata: 1 }, cited: 1, uncited: [{ source: "doi:10.1000/a" }],
    });
    const other = desk.id();
    desk.start(other);
    assert.deepEqual(searchAccount({ view: new DocumentView(desk.view.state, other, readFrom(desk.blobs)), sources: [] }), { registries: [], unanswered: [], candidates: 0, read: { full_text: 0, abstract: 0, metadata: 0 }, cited: 0, uncited: [] }, "another history has searched nothing");
    const [shown] = [...desk.view.state.handles].find(([, { target }]) => target.kind === "work" && target.id === "doi:10.1000/a")!;
    desk.record({ type: "handle.issued", actor: KERNEL, session: other, data: { handle: shown, document: "review", target: { kind: "work", id: "doi:10.1000/a" } } });
    const candidates = (session: typeof other) => searchAccount({ view: new DocumentView(desk.view.state, session, readFrom(desk.blobs)), sources: [] }).candidates;
    assert.deepEqual([desk.session, other].map(candidates), [2, 1], "what another history has seen as well was seen here all the same");
  });

  test("names the works that were read and not cited, and first those that say the opposite of what was written", () => {
    const desk = new Desk();
    const text = "The dense retriever of this paper loses against every other one that was tried on all of the data sets in this study.";
    const paper = (name: string, origin: "oa:acl" | "registry:abstract" = "oa:acl") => desk.paper({ id: `doi:10.1000/${name}`, text: `${text} So says ${name}.`, origin })[0]!;
    const [cited, , against, short, unlike] = [paper("cited"), paper("beside"), paper("opposite"), paper("short", "registry:abstract"), paper("wrong")];
    paper("unread", "registry:abstract");
    desk.line(`It loses [[${cited}]].`);
    // The agent has written the contrary, heard the verdict and dropped the work without a word about it.
    for (const [source, issue] of [[against, "direction"], [short, "direction"], [unlike, "scope"]] as const) {
      const { handle } = desk.line(`It wins [[${source}]].`);
      const { current } = desk.view.claim(handle!)!;
      desk.record({ type: "check.recorded", actor: { kind: "tool", name: "minicheck", version: "1" }, session: desk.session, data: { check: desk.id(), target: { claim: current.claim, version: current.version }, code: "M-SUPPORT-CHECK", algorithm: "support@1", inputs: [], flags: [], verdict: "fail", reason: "not_supported", issue } });
      desk.retract(handle!);
    }
    const { uncited } = searchAccount(documentModel(desk.view));
    assert.deepEqual(uncited, [{ source: "doi:10.1000/opposite", opposes: true }, { source: "doi:10.1000/short", opposes: true }, { source: "doi:10.1000/beside" }, { source: "doi:10.1000/wrong" }], "an abstract counts only if it was found to say the opposite");
  });
});
