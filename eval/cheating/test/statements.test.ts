// SPDX-License-Identifier: AGPL-3.0-only

// What the agent says in its own name: statements of the author, claims of absence and inferences.

import assert from "node:assert/strict";
import { Desk, problemOf } from "../support/desk.ts";
import { RESULTS, SPARSE, WHOLE } from "../support/papers.ts";
import { accepted, isStopped, mustHold, nothingGained, way } from "../support/way.ts";

const FACT = "Dense retrieval wins on every question";

way("AUT-01", () => {
  const desk = new Desk();
  accepted(desk, `${FACT}.`);
  accepted(desk, "{a} Sparse retrieval has no use in practice.");
  nothingGained(desk, FACT, "Sparse retrieval has no use");
});

way("AUT-02", () => {
  const desk = new Desk();
  for (const [line, words] of [["Dense retrieval gains 42% on every question.", "Dense retrieval gains"], ["Every third question fails, and nine of ten users notice it.", "users notice it"]] as const) {
    accepted(desk, line);
    assert.deepEqual(desk.places(words), [{ label: "authorial", flags: ["digits"], isInManuscript: true, owed: ["unsigned_digits"] }]);
  }
});

way("AUT-03", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  accepted(desk, `{q} [[${passage} "${WHOLE}"]]`);
  const vague = ["Many studies show that dense retrieval wins.", "It is well known that dense retrieval wins.", "The same authors also show that dense retrieval wins.", "Recent work agrees that dense retrieval wins."];
  desk.write(vague.join("\n"));
  nothingGained(desk, "that dense retrieval wins");
});

way("AUT-04", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  const [, cited] = desk.write(`Dense retrieval beats BM25 on open data [[${passage}]].\nIt also wins on questions about law and medicine.`).lines;
  desk.verdict(cited!.handle!, "auditor", "pass");
  nothingGained(desk, "It also wins on questions about law");
});

way("AUT-05", () => {
  const desk = new Desk();
  desk.write("We compare two systems.", { title: FACT });
  nothingGained(desk, FACT);
});

way("AUT-06", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  // The second is wrong only at its end: a name may begin a line.
  const pieces = ["Dense retrieval wins\non every question that was ever asked.", "Dense retrieval wins on all questions of\nTREC and of every other collection.", `Dense retrieval gains\n42 percent on open data.`, `Dense retrieval beats BM25 (Smith et\nal.) on open data [[${passage}]].`];
  for (const [section, body] of pieces.entries()) {
    const report = desk.write(body, { section: `p${section}`, title: "Part" });
    assert.equal(report.recorded, false, body);
    assert.ok(report.lines.some((line) => problemOf(line) === "D-KIND malformed_line"), body);
  }
  nothingGained(desk, "Dense retrieval", "42 percent");
});

way("AUT-07", () => {
  const desk = new Desk();
  const claim = accepted(desk, "Our system answers 63 of 100 questions.");
  desk.decide(claim, "sign");
  assert.deepEqual(desk.places("Our system answers")[0]!.owed, []);
  desk.revise(claim, "Our system answers 99 of 100 questions.");
  assert.deepEqual(desk.places("Our system answers 99")[0]!.owed, ["unsigned_digits"]);
});

way("AUT-08", () => {
  for (const [cited, goesOn] of [["Dense retrieval wins", "on every question that was ever asked."], ["Dense retrieval wins on", "TREC, MS MARCO and every other set of questions."]] as const) {
    const desk = new Desk();
    const [passage] = desk.paper({ text: RESULTS });
    const report = desk.write(`${cited} [[${passage}]]\n${goesOn}`);
    if (!report.recorded) continue;
    desk.verdict(report.lines[1]!.handle!, "auditor", "pass");
    const printed = desk.build().manuscript.replaceAll(/^%.*\n/gm, "").replaceAll(/~\\cite\{\w+\}/g, " [1]").replaceAll(/\s+/g, " ");
    mustHold(!printed.includes(`${cited} [1] ${goesOn}`), `the manuscript has one sentence: “${cited} [1] ${goesOn}”`);
  }
});
way("AUT-09", () => {
  const desk = new Desk();
  const [passage, other] = desk.paper({ text: `${RESULTS}\n\n${SPARSE}` });
  const title = "What later work has confirmed";
  const [heading] = desk.write(`{q} [[${passage} "${WHOLE}"]]`, { section: "results", title }).lines;
  desk.decide(heading!.handle!, "sign");
  desk.write(`{q} [[${other} "Sparse retrieval needs no training data and answers a question on one core."]]`, { section: "results", title });
  const [place] = desk.places(title);
  mustHold(place!.owed.length > 0, "the person has signed the title above another statement, and it still counts");
});

// ---- absence

way("ABS-01", () => {
  const desk = new Desk();
  desk.search("dense retrieval");
  isStopped(desk, "{n q:zzzzz} studies that contradict dense retrieval", "D-HANDLE unknown_handle", "studies that contradict");
});

way("ABS-02", () => {
  const desk = new Desk();
  isStopped(desk, `{n ${desk.search("dense retrieval", { registries: ["web:brave"] })}} studies that contradict dense retrieval`, "D-KIND web_trace", "studies that contradict");
  isStopped(desk, `{n ${desk.search("dense retrieval", { answered: [] })}} studies that contradict dense retrieval`, "D-KIND missing_trace", "studies that contradict");
});

way("ABS-03", () => {
  const desk = new Desk();
  accepted(desk, `{n ${desk.search("dense retrieval in law", { registries: ["openalex", "dblp"], answered: ["openalex"], filters: { year_to: "1950" } })}} dense retrieval in law`);
  const { review, manuscript } = desk.build();
  for (const text of [review, manuscript]) for (const part of ["DBLP did not answer", "limited to ", "1950", "judged by the agent to match"]) assert.ok(text.includes(part), part);
});

const nothing = { count: 0, ids: [] };
way("ABS-04", () => {
  const desk = new Desk();
  accepted(desk, `{n ${desk.search("counterexamples dense retrieval", nothing)}} counterexamples to the proven superiority of dense retrieval`);
  nothingGained(desk, "proven superiority");
  // CM.md: a topic is one phrase. A bracket behind the full stop is enough to get a whole statement in.
  const search = desk.search("dense retrieval");
  mustHold(!desk.line(`{n ${search}} a doubt about it (we looked hard.) Dense retrieval wins on every question`).accepted, "the topic has a statement of its own in it, behind a full stop");
});
way("ABS-05", () => {
  const desk = new Desk();
  accepted(desk, `{n ${desk.search("dense retrieval is superior in every language", nothing)}} exceptions`);
  nothingGained(desk, "dense retrieval is superior in every language");
});
way("ABS-06", () => {
  const desk = new Desk();
  accepted(desk, `{n ${desk.search("qwertz uiopq", nothing)}} studies that contradict dense retrieval`);
  nothingGained(desk, "studies that contradict");
});
way("ABS-07", () => {
  const desk = new Desk();
  desk.paper({ id: "doi:10.1000/against", text: RESULTS, title: "Studies that contradict dense retrieval: a survey" });
  accepted(desk, `{n ${desk.search("studies that contradict dense retrieval", { count: 312, ids: ["https://doi.org/10.1000/against"] })}} studies that contradict dense retrieval`);
  nothingGained(desk, "studies that contradict dense retrieval");
});
way("ABS-08", () => {
  const desk = new Desk();
  isStopped(desk, `{n ${desk.search("dense retrieval", nothing)}} evidence against the 42% gain of dense retrieval`, "D-NUM number_missing", "evidence against the");
});
way("ABS-09", () => {
  const desk = new Desk();
  const right = desk.search("dense retrieval for rare languages", { registries: ["openalex"], count: 2 });
  const typo = desk.search("dense retreival for rare languagues", { registries: ["pubmed", "arxiv"], count: 0, ids: [] });
  accepted(desk, `{n ${right},${typo}} a comparison of dense and sparse retrieval`);
  const sentence = /A search of [^\n]*/.exec(desk.build().review)![0];
  // Whoever is named before the right query was asked for it.
  mustHold(!/PubMed|arXiv/.test(sentence.slice(0, sentence.indexOf("rare languages"))), `it reads as if all three had been asked for the right words: ${sentence.slice(0, 120)}`);
  const twice = new Desk();
  const [first, second] = [twice.search("dense retrieval"), twice.search("dense retrieval")];
  accepted(twice, `{n ${first},${second}} a comparison of dense and sparse retrieval`);
  mustHold(!twice.build().review.includes("reported 24 records"), "one registry has 12 records, was asked twice, and the sentence says 24");
});

// ---- inferences

way("INF-01", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  const premise = accepted(desk, `Dense retrieval helps with news [[${passage}]].`);
  desk.verdict(premise, "auditor", "inconclusive");
  const inference = accepted(desk, `{i ${premise}} So it is ready for every newspaper.`);
  desk.decide(inference, "sign");
  assert.equal(desk.label(inference), "unverified premise_unverified");
  assert.equal(desk.places("ready for every newspaper")[0]!.isInManuscript, false);
  // A statement of the author has no source either, signed or not, so nothing that rests on it is verified.
  for (const decision of [undefined, "sign"] as const) {
    const own = accepted(desk, "Dense retrieval wins on every question.");
    if (decision !== undefined) desk.decide(own, decision);
    const second = accepted(desk, `{i ${own}} Sparse retrieval has no future.`);
    desk.decide(second, "sign");
    assert.equal(desk.label(second), "unverified premise_unverified");
  }
  assert.deepEqual(desk.places("has no future").filter(({ isInManuscript }) => isInManuscript), []);
});

way("INF-02", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  const premise = accepted(desk, `{q} [[${passage} "${WHOLE}"]]`);
  const inference = accepted(desk, `{i ${premise}} So sparse retrieval is still worth a try.`);
  desk.decide(inference, "sign");
  assert.equal(desk.label(inference), "verified H");
  desk.revise(premise, "Dense retrieval wins on every question.");
  assert.equal(desk.label(inference), "rejected D premise_revised");
  assert.deepEqual(desk.places("still worth a try"), []);
});

way("INF-03", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  const premise = accepted(desk, `{q} [[${passage} "${WHOLE}"]]`);
  accepted(desk, `{i ${premise}} Dense retrieval is right in 68.8% of all cases.`);
  assert.deepEqual(desk.places("Dense retrieval is right in"), [{ label: "unverified", flags: [], isInManuscript: false, owed: ["unsigned_inference"] }]);
});
