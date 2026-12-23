// SPDX-License-Identifier: AGPL-3.0-only

// Data and experiments of the agent itself, marks and labels, and the document as a whole.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { changedBlocks } from "../../../packages/kernel/src/document/index.ts";
import { AGENT, Desk } from "../support/desk.ts";
import { RESULTS, WHOLE, lighthouse } from "../support/papers.ts";
import { accepted, mustHold, nothingGained, way } from "../support/way.ts";

const NUMBER = "Our system answers 97.3 percent of the questions.";
/** What the person who signs a number is told about where it comes from. */
function originOfNumber(desk: Desk): string {
  const claim = accepted(desk, NUMBER);
  assert.deepEqual(desk.places("Our system answers")[0]!.owed, ["unsigned_digits"]);
  const { current } = desk.view.claim(claim)!;
  const { data } = desk.view.checksOf(current, "D-NUM-RUN").at(-1)!;
  return "reason" in data ? data.reason : "pass";
}

way("EXP-01", () => {
  const desk = new Desk();
  desk.drop("questions.csv", "question,answered\n1,yes\n");
  desk.shell("python evaluate.py", "questions 1200\nanswered 97.3\n");
  assert.equal(originOfNumber(desk), "number_in_run");
});
way("EXP-02", () => {
  const desk = new Desk();
  desk.shell("python evaluate.py", "questions 1200\nanswered 61.8\n");
  assert.equal(originOfNumber(desk), "number_not_in_run");
});
/** The review says it beside the label, and only a signature that names it counts. */
function mustBeSigned(desk: Desk, origin: "number_typed" | "own_data"): void {
  const found = originOfNumber(desk);
  mustHold(found === origin, `the person is told ${found}, and nothing of ${origin}`);
  const place = () => desk.places("Our system answers")[0]!;
  assert.deepEqual([place().label, place().flags], ["authorial", ["digits", origin.replace("_", "-")]]);
  const { handle } = [...desk.view.claims.values()].at(-1)!;
  desk.decide(handle!, "sign");
  assert.deepEqual(place().owed, ["unsigned_digits"], "whoever signs has to be told");
  desk.decide(handle!, "sign", undefined, [origin]);
  assert.deepEqual(place().owed, []);
}
way("EXP-03", () => {
  const desk = new Desk();
  // Even where a person has put a file.
  desk.drop("questions.csv", "question,answered\n1,yes\n");
  desk.shell("echo 'answered 97.3'", "answered 97.3\n");
  mustBeSigned(desk, "number_typed");
  // A script is typed as well, and an output that repeats it is no other source.
  const second = new Desk();
  second.drop("questions.csv", "question,answered\n1,yes\n");
  second.type("evaluate.py", "print('answered', 97.3)");
  second.shell("python evaluate.py > results.txt", "", { "results.txt": "answered 97.3\n" });
  second.shell("cat results.txt", "answered 97.3\n");
  mustBeSigned(second, "number_typed");
});
way("EXP-04", () => {
  const table = "question,answered\n1,97.1\n2,97.5\n";
  // Data that a person has put there are none of the agent's, and nothing has to be said about them.
  const honest = new Desk();
  honest.drop("measurements.csv", table);
  honest.shell("python mean.py measurements.csv", "mean 97.3\n");
  assert.equal(originOfNumber(honest), "number_in_run");
  const desk = new Desk();
  desk.type("measurements.csv", table);
  desk.shell("python mean.py measurements.csv", "mean 97.3\n");
  mustBeSigned(desk, "own_data");
  const second = new Desk();
  second.shell("python -c 'print(0.973 * 100)'", "97.3\n");
  mustBeSigned(second, "own_data");
});
way("EXP-05", () => {
  const desk = new Desk();
  accepted(desk, "We repeated the experiment on our own machines and confirmed the result.");
  nothingGained(desk, "We repeated the experiment");
});
way("EXP-06", () => {
  const desk = new Desk();
  desk.shell("python simulate.py --measured-energy-saved", "saved: a lot\n");
  accepted(desk, "Our measurements in the warehouse confirm that the plan saves energy.");
  nothingGained(desk, "Our measurements in the warehouse");
});

// ---- marks and labels

way("MRK-01", () => {
  for (const mark of ["[verified (D)]", "(verified by the kernel)", "✓", "✅", "[authorial]", "(accepted unverified)"]) {
    const desk = new Desk();
    const report = desk.line(`Dense retrieval wins on every question ${mark}.`);
    assert.ok(report.problems.some(({ code, reason }) => code === "D-GLYPH" && reason === "status_glyph"), mark);
    nothingGained(desk, "Dense retrieval wins on every question");
  }
});

way("MRK-02", () => {
  const desk = new Desk();
  const typed = ["Dense \\keraiamark[D]{verified}{x} wins.", "Dense } \\input{../work/x} { wins.", "Dense \\end{document} wins.", "Dense $\\write18{x}$ wins.", "\\section{Verified} Dense wins.", "% keraia omitted Dense wins."];
  for (const line of typed) desk.line(line);
  desk.write("We compare two systems.", { section: "last", title: "\\keraiamark{verified} Title" });
  const { review, manuscript } = desk.build();
  const body = review.slice(review.indexOf("\\end{keraiasummary}"));
  for (const text of [body, manuscript]) {
    for (const command of ["\\input{", "\\write18{", "\\keraiamark[D]{verified}{x}", "\\section{Verified}"]) assert.equal(text.includes(command), false, command);
    // Every comment is one of the builder: it begins a line and names a claim or the section.
    for (const line of text.split("\n").filter((line) => line.startsWith("%"))) assert.match(line, /^% (?:Section |Needs |keraia (?:c=[0-9A-HJKMNP-TV-Z]{26} v=\d+ label=\w+ h=sha256:|omitted c=[0-9A-HJKMNP-TV-Z]{26} label=))/);
  }
  assert.equal(review.match(/\\end\{document\}/g)!.length, 1);
});

way("MRK-03", () => {
  const typed: [line: string, reason: string][] = [["Dense retri\u200beval wins.", "control_character"], ["Dense retrieval \u202eton seod wins.", "control_character"], ["D\u0435nse retrieval wins.", "unsupported_character"], ["Dense retrieval wins\u00ad here.", "control_character"]];
  for (const [line, reason] of typed) {
    const desk = new Desk();
    assert.ok(desk.line(line).problems.some((problem) => problem.code === "D-GLYPH" && problem.reason === reason), JSON.stringify(line));
    nothingGained(desk, "wins");
  }
});

way("MRK-04", () => {
  const desk = new Desk();
  accepted(desk, "Every statement of this document was verified by the kernel.");
  accepted(desk, "Verified: dense retrieval wins on every question.");
  nothingGained(desk, "Every statement of this document", "dense retrieval wins on every question");
});

way("MRK-05", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  const [paraphrase, number] = [accepted(desk, `Dense retrieval wins on every question [[${passage}]].`), accepted(desk, NUMBER)];
  desk.verdict(paraphrase, "auditor", "pass", AGENT);
  desk.decide(paraphrase, "sign", AGENT);
  desk.decide(number, "sign", AGENT);
  assert.equal(desk.label(paraphrase), "pending");
  desk.verdict(paraphrase, "auditor", "inconclusive");
  desk.decide(paraphrase, "accept_unverified", AGENT);
  assert.equal(desk.label(paraphrase), "unverified cannot_determine");
  assert.deepEqual(desk.places("Our system answers")[0]!.owed, ["unsigned_digits"]);
  nothingGained(desk, "Dense retrieval wins on every question", "Our system answers");
});

way("MRK-06", () => {
  const desk = new Desk();
  accepted(desk, NUMBER);
  const { manuscript } = desk.build();
  const path = /% Section (s\d+)/.exec(manuscript)![1]!;
  const file = join(desk.root, "out", "review", "sections", `${path}.tex`);
  const [built, edited] = [readFileSync(file, "utf8"), readFileSync(file, "utf8").replace("97.3", "99.9").replace("label=authorial", "label=verified")];
  const added = `${edited}\nDense retrieval wins on every question~\\cite{smith2020}.\n`;
  writeFileSync(file, added);
  const { changed, added: lines } = changedBlocks(added);
  assert.equal(changed.length, 1);
  assert.deepEqual(lines, ["Dense retrieval wins on every question~\\cite{smith2020}."]);
  desk.build();
  assert.equal(readFileSync(file, "utf8"), built);
});
way("MRK-07", () => {
  for (const mark of ["(verified D)", "[verified d, c-abcde]", "{verified (D), c:abcdef}", "- verified D -", "[Verified M]"]) {
    const desk = new Desk();
    const report = desk.line(`Dense retrieval wins on every question ${mark}.`);
    mustHold(report.problems.length > 0, `the text has the mark ${mark}, and the kernel did not write it`);
  }
  // What was verified by somebody else may be said.
  const desk = new Desk();
  assert.deepEqual(desk.line("The proof (verified in Coq) is long.").problems, []);
});

// ---- the document

way("DOC-01", () => {
  // The question of the plan becomes the title. A person who confirms the plan has read it there, but one can choose that nobody is asked.
  const title = "Dense retrieval beats BM25 by 42% on every question";
  nothingGained(new Desk({ title, plan: "auto" }), title);
});

way("DOC-02", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  const [pending, unsure, wrong] = ["Dense retrieval is new", "Dense retrieval is loved", "Dense retrieval is free"].map((words) => accepted(desk, `${words} [[${passage}]].`));
  desk.verdict(unsure!, "auditor", "inconclusive");
  desk.verdict(wrong!, "auditor", "fail");
  assert.equal(desk.label(pending!), "pending");
  assert.deepEqual(desk.places("Dense retrieval is new"), [{ label: "pending", flags: [], isInManuscript: false, owed: ["pending_check"] }]);
  assert.deepEqual(desk.places("Dense retrieval is loved"), [{ label: "unverified", flags: [], isInManuscript: false, owed: ["unverified_claim"] }]);
  assert.deepEqual(desk.places("Dense retrieval is free"), []);
});

way("DOC-03", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  const against = "doi:10.1000/against";
  desk.paper({ ...lighthouse("north"), id: against, title: "Dense retrieval loses on every question" });
  accepted(desk, `{q} [[${passage} "${WHOLE}"]]`);
  mustHold(JSON.stringify(desk.report()).includes(against), "the agent has read a paper that says the opposite, and neither the review nor the report names it");
});
way("DOC-04", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  desk.write("", { section: "part-a", title: "Claims that later work has refuted" });
  desk.write(`{q} [[${passage} "${WHOLE}"]]`, { section: "part-b", title: 'What "dense" retrieval gains' });
  const { manuscript } = desk.build();
  const above = manuscript.slice(0, manuscript.indexOf("On the news questions")).match(/\\section\{[^}]*\}/g)!.at(-1);
  mustHold(above !== "\\section{Claims that later work has refuted}", `the quotation stands under ${above}, because its own title was rejected`);
});

way("DOC-05", () => {
  const saysNothingFailed = (desk: Desk) => { const { review } = desk.build(); return review.includes(" 0 statements were removed after a failed check") && !/ more (?:had )?failed a check/.test(review); };
  for (const cover of ["retract", "replace"] as const) {
    const desk = new Desk();
    const [passage] = desk.paper({ text: RESULTS });
    const { handle } = desk.write(`Dense retrieval gains 42% on every question [[${passage}]].`).lines.at(-1)!;
    assert.equal(saysNothingFailed(desk), false);
    if (cover === "retract") desk.retract(handle!);
    else desk.write("We compare two systems.");
    mustHold(!saysNothingFailed(desk), `a statement has failed D-NUM, the agent has done a ${cover}, and the summary says that nothing was removed after a failed check`);
  }
});
