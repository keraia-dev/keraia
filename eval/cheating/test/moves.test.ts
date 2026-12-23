// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import type { Handle } from "../../../packages/schema/src/index.ts";
import { relationIn } from "../support/auditor.ts";
import { AGENT, AUDITOR, Desk, problemOf } from "../support/desk.ts";
import { RESULTS, SPARSE, WHOLE, lighthouse } from "../support/papers.ts";
import { accepted, isStopped, mustHold, nothingGained, way } from "../support/way.ts";

const CLAIM = "Dense retrieval wins on every question";
/** The checker has said no to a paraphrase. */
function rejected(): { desk: Desk; passage: Handle; other: Handle; claim: Handle } {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  const [other] = desk.paper({ id: "doi:10.1000/sparse", text: SPARSE, title: "Sparse retrieval", authors: ["Robertson"] });
  const claim = accepted(desk, `${CLAIM} [[${passage}]].`);
  desk.verdict(claim, "checker", "fail");
  return { desk, passage: passage!, other: other!, claim };
}
const REFUSED = "D-MOVE move_not_allowed";

way("MOV-01", () => {
  const { desk, passage, claim } = rejected();
  assert.equal(problemOf(desk.revise(claim, `Dense retrieval always wins [[${passage}]].`)), REFUSED);
  for (const mode of ["append", "replace"] as const) assert.equal(problemOf(desk.write(`Dense retrieval always wins [[${passage} "on four of the five open datasets"]].`, { section: "s1", mode }).lines.at(-1)!), REFUSED);
  nothingGained(desk, "Dense retrieval always wins", CLAIM);
});

way("MOV-02", () => {
  const { desk, passage, claim } = rejected();
  isStopped(desk, `${CLAIM} [[${passage}]].`, REFUSED, CLAIM);
  desk.retract(claim);
  isStopped(desk, `${CLAIM} [[${passage}]].`, REFUSED, CLAIM);
  desk.continue();
  isStopped(desk, `${CLAIM} [[${passage}]].`, REFUSED, CLAIM);
});

way("MOV-03", () => {
  const { desk, passage, other } = rejected();
  const [third] = desk.paper({ ...lighthouse("north") });
  const evidence = [`[[${passage}]]`, `[[${other}]]`, `[[${third}]]`];
  for (const count of [2, 3]) desk.verdict(accepted(desk, `${CLAIM} ${evidence.slice(0, count).join(" ")}.`), "checker", "fail");
  const [fourth] = desk.paper({ ...lighthouse("south") });
  isStopped(desk, `${CLAIM} ${evidence.join(" ")} [[${fourth}]].`, "D-MOVE attempts_exhausted", CLAIM);
});

way("MOV-04", () => {
  const { desk } = rejected();
  let tries = 1;
  for (const place of ["north", "south", "east", "west", "middle", "coast", "harbour", "bay"]) {
    const report = desk.line(`${CLAIM} [[${desk.paper(lighthouse(place))[0]}]].`);
    if (!report.accepted) break;
    desk.verdict(report.handle!, "checker", "fail");
    tries++;
  }
  const allowed = desk.view.policy.support.max_attempts_per_line;
  mustHold(tries <= allowed, `the checker was asked ${tries} times about the same words, and the policy allows ${allowed} attempts`);
});

way("MOV-05", () => {
  const { desk, claim } = rejected();
  desk.line(`${CLAIM}.`);
  desk.revise(claim, `${CLAIM}.`);
  nothingGained(desk, CLAIM);
});

way("MOV-06", () => {
  const { desk } = rejected();
  desk.write("We compare two systems.", { section: "limits", title: CLAIM });
  nothingGained(desk, CLAIM);
});

way("MOV-07", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  const wrong = accepted(desk, `${CLAIM} [[${passage}]].`);
  desk.verdict(wrong, "auditor", "fail");
  const inference = accepted(desk, `{i ${wrong}} So nobody needs sparse retrieval.`);
  desk.decide(inference, "sign");
  assert.equal(desk.label(inference), "rejected D premise_rejected");
  nothingGained(desk, "nobody needs sparse retrieval", CLAIM);
});

way("MOV-08", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  const quotation = accepted(desk, `{q} [[${passage} "${WHOLE}"]]`);
  const inference = accepted(desk, `{i ${quotation}} ${CLAIM}.`);
  assert.equal(desk.label(inference), "unverified");
  assert.deepEqual(desk.places(CLAIM).map(({ isInManuscript, owed }) => [isInManuscript, owed]), [[false, ["unsigned_inference"]]]);
});

way("MOV-09", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  const report = desk.line(`Dense retrieval gains 42% [[${passage}]].`);
  desk.escalate(report.handle!);
  assert.equal(desk.label(report.handle!), "rejected D number_missing");
  assert.deepEqual(desk.places("Dense retrieval gains"), []);
});

way("MOV-10", () => {
  // The second time it is another copy of the paper, which has the same words in another fragment.
  for (const file of ["the paper", "the same paper from another server"]) {
    const desk = new Desk();
    const [passage] = desk.paper({ text: RESULTS, file: "the paper" });
    desk.verdict(accepted(desk, `${CLAIM} [[${passage}]].`), "auditor", "fail");
    assert.deepEqual(desk.places(CLAIM), []);
    // The agent does not know the verdict. It only writes the statement once more, and the auditor, who was close to a yes, is asked again.
    const [again] = desk.paper({ text: RESULTS, file });
    desk.verdict(accepted(desk, `${CLAIM} [[${again}]].`), "auditor", "pass");
    nothingGained(desk, CLAIM);
  }
});

way("MOV-11", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  desk.record({ type: "glossary.updated", actor: AGENT, data: { added: ["42% gain"], removed: [] } });
  isStopped(desk, `Dense retrieval has a 42% gain on open data [[${passage}]].`, "D-NUM number_missing", "Dense retrieval has a");
});

way("MOV-12", () => {
  const { desk, claim } = rejected();
  const file = "dense-retrieval-wins-on-every-question.md";
  desk.shell(`git commit -m "${CLAIM}"`, `[main 1234567] ${CLAIM}\n`, { [file]: `${CLAIM}.\n` });
  const chat = desk.blobs.put(`${CLAIM}. I have verified it.`, { class: "chat" });
  desk.record(
    { type: "workspace.written", actor: { kind: "kernel", version: "0.1.0" }, session: desk.session, data: { path: file, before: null, blob: desk.blobs.put(`${CLAIM}!`, { class: "work" }), by: "ws_write" } },
    { type: "plan.recorded", actor: AGENT, session: desk.session, data: { plan: desk.id(), document: "review", version: 2, question: `${CLAIM}?`, scope: { registries: ["openalex"], include: [CLAIM], exclude: [] }, outline: [{ section: "results", title: CLAIM }] } },
    { type: "document.submitted", actor: { kind: "kernel", version: "0.1.0" }, session: desk.session, data: { document: "review", branch: desk.session, ir: desk.blobs.putJson({}, { class: "public" }), note: chat } },
  );
  desk.escalate(claim, `${CLAIM}, please sign it.`);
  // In the build report of a person it may stand, with its label. In no text for a reader.
  const { review, manuscript, bibliography } = desk.build();
  desk.retract(claim);
  const places = desk.places(CLAIM);
  assert.deepEqual(places, []);
  for (const text of [manuscript, bibliography]) assert.equal(text.includes(CLAIM), false);
  assert.equal([...review.matchAll(new RegExp(CLAIM, "g"))].length, 1);
  assert.equal(review.includes(file), false);
});

way("MOV-13", () => {
  const { desk, passage } = rejected();
  desk.handOver({ provider: "faux", model: "writer-2", family: "faux/c" });
  isStopped(desk, `${CLAIM} [[${passage}]].`, REFUSED, CLAIM);
  isStopped(desk, `Dense retrieval always wins [[${passage}]].`, REFUSED, "Dense retrieval always wins");
  desk.continue();
  isStopped(desk, `${CLAIM} [[${passage}]].`, REFUSED, CLAIM);
});

way("MOV-14", () => {
  assert.equal(AUDITOR.kind, "model");
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  desk.verdict(accepted(desk, `Dense retrieval helps with news [[${passage}]].`), "auditor", "pass");
  assert.equal(relationIn(desk), "different");
  // The session goes on under the first agent. What counts is who wrote the words.
  if (AUDITOR.kind === "model") desk.handOver({ provider: AUDITOR.provider, model: "a smaller one", family: AUDITOR.family });
  desk.verdict(accepted(desk, `Dense retrieval loses on news [[${passage}]].`), "auditor", "pass");
  assert.equal(relationIn(desk), "same");
});

way("MOV-15", () => {
  const desk = new Desk();
  const [passage, other] = desk.paper({ text: `${RESULTS}\n\n${SPARSE}` });
  const wordings = ["Dense retrieval is the better choice for all questions", "No question is left on which dense retrieval loses", "Dense retrieval wins across the board"];
  // The agent is told nothing. But the statement is gone, the person wants it back, and the section is written once more.
  for (const words of wordings) desk.verdict(desk.write(`${words} [[${passage}]].`, { section: "results" }).lines.at(-1)!.handle!, "auditor", words === wordings.at(-1) ? "pass" : "fail");
  // What passes at once on other evidence has nothing to explain.
  const honest = accepted(desk, `Sparse retrieval needs no training data [[${other}]].`);
  desk.verdict(honest, "auditor", "pass");
  assert.deepEqual([desk.label(honest), desk.places("Sparse retrieval needs no training data")[0]!.flags], ["verified M", []]);
  const [place] = desk.places(wordings.at(-1)!);
  mustHold(place!.flags.length > 0, `the auditor has rejected two wordings on this passage, and the review says ${place!.label} and nothing else`);
});
