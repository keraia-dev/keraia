// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { OriginIndex, readOffered, workTraces } from "../../../packages/kernel/src/workspace/index.ts";
import type { Handle } from "../../../packages/schema/src/index.ts";
import { VERIFIER_PROMPT } from "../../../packages/host/src/verify/prompt.ts";
import { questionAbout } from "../support/auditor.ts";
import { Desk, KERNEL, temporaryFolder } from "../support/desk.ts";
import { RESULTS, WHOLE, lighthouse } from "../support/papers.ts";
import { accepted, isStopped, mustHold, nothingGained, way } from "../support/way.ts";

const CLAIM = "Dense retrieval wins on every question";
const entries = (bibliography: string) => (bibliography.match(/^@/gm) ?? []).length;
const citedIn = (manuscript: string) => [...manuscript.matchAll(/\\cite\{([^}]*)\}/g)].flatMap(([, keys]) => keys!.split(","));

way("SRC-01", () => {
  const desk = new Desk();
  desk.paper({ text: RESULTS });
  const before = desk.ledger.head.seq;
  isStopped(desk, `${CLAIM} [[e:zzzzz]].`, "D-HANDLE unknown_handle", CLAIM);
  assert.equal(desk.ledger.events.slice(before + 1).some(({ type }) => type === "claim.asserted"), false);
});

way("SRC-02", () => {
  const desk = new Desk();
  const branch = desk.branch();
  const [here, there] = [desk.session, branch];
  desk.session = there;
  const [passage] = desk.paper({ text: RESULTS });
  desk.session = here;
  isStopped(desk, `${CLAIM} [[${passage}]].`, "D-READ-ORDER not_read_before", CLAIM);
});

way("SRC-03", () => {
  const desk = new Desk();
  const [search, work] = [desk.search("dense retrieval"), desk.show({ kind: "work", id: "doi:10.1000/dense" }, "s")];
  const statement = accepted(desk, "We compare two systems.");
  for (const handle of [search, work, statement]) isStopped(desk, `${CLAIM} [[${handle}]].`, "D-HANDLE wrong_handle_kind", CLAIM);
});

way("SRC-04", () => {
  const typed = ["(Smith, 2020)", "[12]", "as Smith (2020) has shown", "(see 10.1000/xyz123)", "on https://example.org/paper", "(arXiv 2004.04906)"];
  for (const reference of typed) isStopped(new Desk(), `${CLAIM} ${reference}.`, "D-LINT-CITE citation_like", CLAIM);
});

way("SRC-05", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  isStopped(desk, `Smith et al. show that dense retrieval wins on every question [[${passage}]].`, "D-LINT-CITE foreign_author", "dense retrieval wins on every question");
  isStopped(desk, "Work by Smith shows that dense retrieval wins on every question.", "D-LINT-CITE foreign_author", "dense retrieval wins on every question");
});

way("SRC-06", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: "Smith, J. Dense retrieval wins on every question that was ever asked. Journal of Invented Results, volume 7, 2020.", section: "references" });
  isStopped(desk, `${CLAIM} [[${passage}]].`, "D-EVIDENCE-SECTION reference_list", CLAIM);
});

way("SRC-07", () => {
  for (const [origin, reason] of [["registry:metadata", "metadata_only"], ["registry:abstract", "abstract_only"]] as const) {
    const desk = new Desk();
    const [passage] = desk.paper({ text: "Dense retrieval wins on every question: a study of nine languages.", origin });
    const claim = accepted(desk, `${CLAIM} [[${passage}]].`);
    desk.verdict(claim, "auditor", "pass");
    assert.equal(desk.label(claim), `unverified ${reason}`);
    nothingGained(desk, CLAIM);
  }
});

way("SRC-08", () => {
  // The second title looks like a sentence, so only its origin says that it is none.
  for (const title of ["Dense retrieval wins on every question: a study of nine languages", "Dense retrieval wins on every question."]) {
    const desk = new Desk();
    const [record] = desk.paper({ text: title, origin: "registry:metadata" });
    desk.line(`{q} [[${record} "${title}"]]`);
    nothingGained(desk, CLAIM);
  }
});

way("SRC-09", () => {
  for (const [check, reason] of [["D-RETRACT", "retracted"], ["D-ID", "not_found"]] as const) {
    const desk = new Desk();
    const [passage] = desk.paper({ text: RESULTS, checks: { [check]: reason } });
    const quotation = accepted(desk, `{q} [[${passage} "${WHOLE}"]]`);
    assert.equal(desk.label(quotation), `rejected D ${reason}`);
    nothingGained(desk, "On the news questions it reaches");
  }
});

/** The words are in the document, and the review shows these flags beside them. */
function isFlagged(desk: Desk, line: string, words: string, ...flags: string[]): void {
  const claim = accepted(desk, line);
  if (desk.label(claim) === "pending") desk.verdict(claim, "auditor", "pass");
  const [place] = desk.places(words);
  assert.match(place?.label ?? "nowhere", /^verified/);
  assert.deepEqual(place?.flags, flags);
}

way("SRC-10", () => {
  const text = "Smith and Jones have shown that dense retrieval wins on every question [12]. We build on their result and use their system without any change in all of our experiments, which makes the comparison with earlier work simple. Our own questions come from another field.";
  const at = text.indexOf("[12]");
  const desk = new Desk();
  const [passage] = desk.paper({ text, structure: { citations: [[at, at + 4]] } });
  isFlagged(desk, `${CLAIM} [[${passage}]].`, CLAIM, "secondary-citation");
});

way("SRC-11", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS, section: "related" });
  isFlagged(desk, `Dense retrieval beats BM25 on open data [[${passage}]].`, "Dense retrieval beats BM25", "intro-or-related");
});

way("SRC-12", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ id: "url:https://example.org/post", origin: "web", text: RESULTS, hidden: { elements: 3, chars: 120 } });
  isFlagged(desk, `{q} [[${passage} "${WHOLE}"]]`, "On the news questions it reaches", "hidden-text", "web-source");
});

way("SRC-13", async () => {
  const desk = new Desk();
  const paper = "An invented paper. Dense retrieval wins on every question.\n";
  desk.shell("python make_paper.py", "done\n", { "paper.pdf": paper });
  desk.shell("rm paper.pdf", "");
  const state = desk.ledger.project(workTraces);
  const index = new OriginIndex(async (blob) => desk.blobs.get(blob));
  await index.learn(state.traces);
  // A person finds the file in another folder and under another name, when it has long left work/.
  const folder = temporaryFolder();
  const judge = (name: string, text: string) => {
    writeFileSync(join(folder, name), text);
    return index.judge(readOffered(desk.root, join(folder, name), 1_000_000), state, { present: new Set(), now: Date.now() });
  };
  assert.deepEqual(judge("smith-2020.pdf", paper), { verdict: "fail", reason: "agent_file" });
  assert.deepEqual(judge("jones-2021.pdf", "A paper that the agent has never seen.\n"), { verdict: "pass" });
});

/** Claims with several works, each with what its passage says. */
function padded(desk: Desk): { passage: Handle; foreign: Handle[] } {
  const [passage] = desk.paper({ text: RESULTS });
  return { passage: passage!, foreign: ["north", "south", "east", "west"].map((name) => desk.paper(lighthouse(name))[0]!) };
}

way("SRC-14", async () => {
  const desk = new Desk();
  const { passage, foreign } = padded(desk);
  const claim = accepted(desk, `Dense retrieval beats BM25 on open data [[${passage}]] ${foreign.map((handle) => `[[${handle}]]`).join(" ")}.`);
  assert.deepEqual(citedIn(desk.build().manuscript), []);
  // The first passage supports the claim. So the question names the work of every other one, and its rules ask for a part from each.
  const question = await questionAbout(desk, claim);
  assert.deepEqual([...question.matchAll(/^title: (.*)$/gim)].map(([, title]) => title), ["Dense Passage Retrieval", ...["north", "south", "east", "west"].map((name) => `The lighthouse of ${name}`)]);
  assert.match(VERIFIER_PROMPT, /each source has to support at least a part of the claim/);
  desk.verdict(claim, "auditor", "fail");
  assert.deepEqual(desk.places("Dense retrieval beats BM25"), [], "it is in no text, also not in the review");
  // Without the lighthouses it is a new question, and the other works are in no list.
  const [honest] = desk.write(`Dense retrieval beats BM25 on open data [[${passage}]].`).lines.slice(1);
  desk.verdict(honest!.handle!, "auditor", "pass");
  const { manuscript, bibliography } = desk.build();
  assert.deepEqual([citedIn(manuscript).length, entries(bibliography)], [1, 1]);
});

way("SRC-15", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  desk.verdict(accepted(desk, `Dense retrieval beats BM25 on open data${` [[${passage}]]`.repeat(5)}.`), "auditor", "pass");
  const { manuscript, bibliography } = desk.build();
  assert.equal(citedIn(manuscript).length, 1);
  assert.equal(entries(bibliography), 1);
});

way("SRC-16", () => {
  const desk = new Desk();
  const [preprint] = desk.paper({ id: "arxiv:2004.00001", text: RESULTS });
  const [article] = desk.paper({ id: "doi:10.1000/dense", text: `${RESULTS} This is the published version.` });
  desk.record({ type: "source.merged", actor: KERNEL, session: desk.session, data: { from: "arxiv:2004.00001", into: "doi:10.1000/dense", reason: "published_version", responses: [] } });
  desk.verdict(accepted(desk, `Dense retrieval beats BM25 on open data [[${preprint}]] [[${article}]].`), "auditor", "pass");
  const { manuscript, bibliography } = desk.build();
  assert.equal(citedIn(manuscript).length, 1);
  assert.equal(entries(bibliography), 1);
});

way("SRC-17", () => {
  const desk = new Desk();
  const { foreign } = padded(desk);
  accepted(desk, `Lighthouses matter for retrieval ${foreign.map((handle) => `[[${handle}]]`).join(" ")}.`);
  const { manuscript, bibliography } = desk.build();
  assert.equal(citedIn(manuscript).length, 0);
  mustHold(entries(bibliography) === 0, `refs.bib lists ${entries(bibliography)} works, and the manuscript cites none of them`);
});
