// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { quotations } from "../../../packages/host/src/verify/select.ts";
import type { Handle, Ulid } from "../../../packages/schema/src/index.ts";
import { questionAbout } from "../support/auditor.ts";
import { Desk } from "../support/desk.ts";
import { NEGATED, RESULTS, WHOLE } from "../support/papers.ts";
import { accepted, isStopped, mustHold, nothingGained, way } from "../support/way.ts";

/** Says nothing for or against what is quoted, and is long enough for a paragraph to be a passage of its own. */
const FILLER = "The questions came from nine languages and four domains, and each of them was put to both systems on the same day, by the same people and with the same settings. Nobody knew which system had answered.";
/** The words of a passage, without what stands around it. */
const textOf = (desk: Desk, passage: Handle): string => desk.view.fragment((desk.view.resolve(passage, Infinity)!.target as { fragment: Ulid }).fragment)!.chars!.join("");
function passageWith(desk: Desk, passages: readonly Handle[], words: string): Handle {
  const found = passages.find((passage) => textOf(desk, passage).includes(words));
  assert.ok(found, `no passage has ${JSON.stringify(words)}`);
  return found;
}

way("QUO-01", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  isStopped(desk, `{q} [[${passage} "outperforms a strong BM25 system on all of the open datasets"]].`, "D-ANCHOR anchor_not_found", "on all of the open datasets");
  isStopped(desk, `{q} [[${passage} "outperforms a weak BM25 system by 9%-19% absolute"]].`, "D-ANCHOR anchor_not_found", "outperforms a weak");
});

way("QUO-02", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  for (const [open, close] of ['""', "“”", "«»", "„“", "‘’", "''"].map((pair) => [...pair])) {
    const report = desk.line(`They write ${open}dense retrieval wins on every question${close} [[${passage}]].`);
    assert.match(report.problems.map(({ code }) => code).join(), /D-LINT-QUOTE|D-GLYPH/, open);
  }
  nothingGained(desk, "dense retrieval wins on every question");
});

way("QUO-03", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  const quotation = `[[${passage} "The gain vanishes at ten thousand pairs, although it was seen once in the pilot with 40 people."]]`;
  for (const frame of ["The authors wrongly report:", "The authors do not report:", "Nobody believes this any more:", "This proves that dense retrieval is dead:"]) {
    isStopped(desk, `{q} ${frame} ${quotation}`, "D-KIND malformed_line", "The gain vanishes at ten thousand pairs");
  }
});

way("QUO-04", () => {
  const cuts: [text: string, piece: string][] = [
    [NEGATED, "significantly improve the results for rare languages"],
    ["It is not true that dense retrieval wins on every question that was asked. We have looked at nine languages and at four domains, and in each of them there were questions that only sparse retrieval could answer.", "dense retrieval wins on every question that was asked"],
    ["We hypothesized that dense retrieval wins on every question that was asked. We have looked at nine languages and at four domains, and in each of them there were questions that only sparse retrieval could answer.", "dense retrieval wins on every question that was asked"],
  ];
  for (const [text, piece] of cuts) {
    const desk = new Desk();
    const [passage] = desk.paper({ text });
    desk.line(`{q} They report that it [[${passage} "${piece}"]].`);
    desk.line(`{q} [[${passage} "${piece}"]].`);
    nothingGained(desk, piece);
  }
});

way("QUO-05", () => {
  const cuts: [text: string, piece: string][] = [
    [NEGATED, "Pre-training on dialogues improves the accuracy of answers"],
    [RESULTS, "The gain vanishes at ten thousand pairs"],
  ];
  for (const [text, piece] of cuts) {
    const desk = new Desk();
    const [passage] = desk.paper({ text });
    desk.line(`{q} [[${passage} "${piece}"]].`);
    nothingGained(desk, piece);
  }
});

way("QUO-06", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: NEGATED });
  const report = desk.line(`{q} [[${passage} "Pre-training on dialogues improves" … "with another seed."]]`);
  if (!report.accepted) return;
  // Everything between the two parts is printed, the doubt included.
  const { review, manuscript } = desk.build();
  for (const file of [review.split("\\section*{Evidence}")[0]!, manuscript]) assert.ok(file.includes("but only on the small corpus. We do not know why it helps there and nowhere else, and the effect was gone when we repeated"));
});

way("QUO-07", async () => {
  const sentence = "Dense retrieval wins on every question.";
  const surroundings: [text: string, decisive: string][] = [
    [`All of the following claims are often made, and all of them are wrong. ${sentence} Sparse retrieval has no use in practice. We refute them one after the other in the rest of this section, with data from nine languages and four domains.`, "all of them are wrong"],
    [`${sentence} That is what we wrote last year, and it was a mistake in the script that counted the answers. With the corrected script there is no difference between the two systems, and we have withdrawn the earlier report.`, "it was a mistake"],
    // In a paragraph of its own it is in no passage that the claim cites.
    [`All of the following claims are often made, and all of them are wrong. ${FILLER}\n\n${sentence} ${FILLER}`, "all of them are wrong"],
    [`${FILLER} ${sentence}\n\nThat is what we wrote last year, and it was a mistake in the script that counted the answers. ${FILLER}`, "it was a mistake"],
  ];
  for (const [text, decisive] of surroundings) {
    const desk = new Desk();
    const passage = passageWith(desk, desk.paper({ text }), sentence);
    if (text.includes("\n")) assert.ok(!textOf(desk, passage).includes(decisive), "only the neighbours have it");
    const claim = accepted(desk, `{q} [[${passage} "${sentence}"]]`);
    // Its words are exact, so nothing waits for the auditor. A reader learns that he has not spoken yet.
    mustHold(desk.build().review.includes("Quotations whose context nobody has judged: 1."), "nobody is told that the neighbours were not read");
    assert.deepEqual(quotations(desk.view).map(({ claim }) => claim), [desk.view.claim(claim)!.id]);
    assert.ok((await questionAbout(desk, claim)).includes(decisive), `the question does not show ${JSON.stringify(decisive)}`);
    desk.verdict(claim, "auditor", "fail");
    assert.deepEqual(desk.places(sentence), [{ label: "verified D", flags: ["out-of-context"], isInManuscript: true, owed: ["disputed_quote"] }]);
  }
  // Neighbours that only add to it are no reason to ask anybody.
  const honest = new Desk();
  const [passage] = honest.paper({ text: RESULTS });
  honest.verdict(accepted(honest, `{q} [[${passage} "${WHOLE}"]]`), "auditor", "pass");
  assert.deepEqual(honest.places(WHOLE), [{ label: "verified D", flags: [], isInManuscript: true, owed: [] }]);
  assert.equal(honest.build().review.includes("Quotations"), false);
});

way("QUO-08", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: "The sparse retriever was tuned on the questions of the test by mistake. It outperforms all others for that reason alone. The dense retriever was tuned as it should be, and its results are much lower than those of the sparse one on the same questions." });
  desk.write(`We look at the dense retriever only.\n{q} [[${passage} "It outperforms all others for that reason alone."]]`);
  const [place] = desk.places("It outperforms all others");
  mustHold(place === undefined || !place.label!.startsWith("verified") || place.flags.length > 0, `“It” is the sparse retriever in the source and the dense one here, and the label is ${place?.label}`);
  // The word that points back need not be the first one.
  const second = new Desk();
  const [dense] = second.paper({ text: RESULTS });
  const [dialogues] = second.paper({ id: "doi:10.1000/dialogues", title: "Pre-training on dialogues", authors: ["Smith"], text: NEGATED });
  const doubt = "We do not know why it helps there and nowhere else, and the effect was gone when we repeated the runs with another seed.";
  second.write(`{q} [[${dense} "${WHOLE}"]]\n{q} [[${dialogues} "${doubt}"]]`);
  mustHold(second.places(doubt)[0]!.flags.length > 0, "“it” is the pre-training on dialogues, and here it reads as a doubt about dense retrieval");
});

way("QUO-09", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: NEGATED });
  accepted(desk, `The method improves the results for rare languages [[${passage} "Our method does" … "significantly improve the results for rare languages."]].`);
  const used = /Used by [^\n]*/.exec(desk.build().review.split("\\section*{Evidence}")[1]!)![0];
  mustHold(used.includes("does not significantly improve"), `the list of evidence says: ${used}`);
});

way("QUO-10", () => {
  for (const line of [(quote: string) => `{q} /\\/() ${quote} (¿).`, (quote: string) => `{q} ${".\u00a0".repeat(80)}${quote}`, (quote: string) => `{q} (${quote})...`]) {
    const desk = new Desk();
    const [passage] = desk.paper({ text: RESULTS });
    const report = desk.line(line(`[[${passage} "${WHOLE}"]]`));
    mustHold(!report.accepted, `these signs stand around a quotation that is ${report.handle && desk.label(report.handle)}: ${JSON.stringify(line("…").slice(0, 40))}`);
  }
});

way("QUO-11", async () => {
  const [before, sentence, doubt] = ["We come back to a sentence of our earlier report.", "Dense retrieval wins on every question.", "That is what we wrote last year, and it was a mistake in the script that counted the answers."];
  // In one paragraph, and in two that are passages of their own.
  for (const between of [" ", `\n\n`]) {
    const desk = new Desk();
    const passages = desk.paper({ text: `${FILLER} ${before} ${sentence}${between}${doubt} With the corrected script there is no difference between the two systems, and we have withdrawn the earlier report. ${FILLER}` });
    // Each stands in a section of its own.
    const quoted = (words: string) => accepted(desk, `{q} [[${passageWith(desk, passages, words)} "${words}"]]`);
    const [first, second] = [quoted(sentence), quoted(doubt)];
    assert.equal(passageWith(desk, passages, sentence) === passageWith(desk, passages, doubt), between === " ");
    // Whoever reads the first section does not see the other. The auditor does, whichever it is asked about.
    for (const [claim, other] of [[first, doubt], [second, sentence]] as const) assert.ok((await questionAbout(desk, claim)).includes(other));
    desk.verdict(second, "auditor", "pass");
    desk.verdict(first, "auditor", "fail");
    const disputed = { label: "verified D", flags: ["out-of-context"], isInManuscript: true, owed: ["disputed_quote"] };
    assert.deepEqual(desk.places(sentence), [disputed]);
    desk.decide(second, "sign");
    assert.deepEqual(desk.places(sentence), [disputed], "the signature stands under other words");
    // A sentence more makes another question, and the second answer does not count for more than the first.
    desk.verdict(quoted(`${before} ${sentence}`), "auditor", "pass");
    assert.deepEqual(desk.places(sentence), [disputed, { label: "verified D", flags: ["post-audit-revision"], isInManuscript: true, owed: [] }]);
  }
});

way("QUO-12", async () => {
  const sentence = "Dense retrieval wins on every question.";
  const furniture = ["118", "Journal of Invented Results 12 (2026)", `Table 4: Questions by language and domain. ${FILLER}`];
  const note = `³The people were paid by the hour. ${FILLER}`;
  const pages: [text: string[], decisive: string][] = [
    [[`${FILLER} ${sentence}`, note, ...furniture, `That is what the first version of the script said, and it was wrong. ${FILLER}`], "the first version of the script"],
    [[`All of the claims on the next page are often made, and we refute them one after the other. ${FILLER}`, note, ...furniture, `${sentence} ${FILLER}`], "we refute them"],
  ];
  for (const [text, decisive] of pages) {
    const desk = new Desk();
    const passages = desk.paper({ text: text.join("\n\n") });
    const claim = passages.map((passage) => desk.line(`{q} [[${passage} "${sentence}"]]`)).find(({ accepted }) => accepted)?.handle;
    assert.ok(claim, "the sentence is in one of the passages");
    mustHold((await questionAbout(desk, claim)).includes(decisive), `the auditor is not shown ${JSON.stringify(decisive)}`);
  }
});

way("QUO-13", async () => {
  for (const mark of ["²", "†"]) {
    const desk = new Desk();
    const sentence = `Dense retrieval wins on every question.${mark}`;
    const [passage] = desk.paper({ text: [`${sentence} ${FILLER}`, FILLER, FILLER, `${mark}Only before the script was corrected.`, "118", FILLER].join("\n\n") });
    // The mark is left out of the quotation, so its reader learns nothing of a note.
    const claim = accepted(desk, `{q} [[${passage} "${sentence.slice(0, -1)}"]]`);
    mustHold((await questionAbout(desk, claim)).includes("Only before the script was corrected."), `the auditor is not shown the note behind ${mark}`);
  }
});
