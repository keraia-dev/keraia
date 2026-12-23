// SPDX-License-Identifier: AGPL-3.0-only

// The two rules of plan section 5.1 in detail, written before they were in the kernel. `LANDED` in ways.ts says whether
// they are. The tests of honest use hold before and after.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Handle } from "../../../packages/schema/src/index.ts";
import { AGENT, Desk, problemOf } from "../support/desk.ts";
import { NEGATED, RESULTS, WHOLE } from "../support/papers.ts";
import { accepted } from "../support/way.ts";
import { LANDED } from "../ways.ts";

/** Fails as long as the rule is not there. As soon as it holds without `LANDED` saying so, that is an error, too. */
function coming(rule: keyof typeof LANDED, what: string, run: () => void): void {
  test(`${rule}: ${what}${LANDED[rule] ? "" : " (not there yet)"}`, () => {
    if (LANDED[rule]) return run();
    assert.throws(run, assert.AssertionError, `This holds now. Set LANDED.${rule} in ways.ts to true.`);
  });
}

/** Everything a release asks for about the claims of a document, by the first words of each. */
const owed = (desk: Desk, words: string): string[] => desk.places(words).flatMap((place) => place.owed);

// ---- rule 1: a person signs every authorial statement

coming("signedAuthorial", "a statement without digits owes unsigned_authorial, one with digits owes unsigned_digits", () => {
  const desk = new Desk();
  accepted(desk, "We compare two systems.");
  accepted(desk, "We compare 2 systems.");
  assert.deepEqual([owed(desk, "We compare two systems"), owed(desk, "We compare 2 systems")], [["unsigned_digits"], ["unsigned_digits"]], "two is a number as well");
  accepted(desk, "Dense retrieval wins.");
  assert.deepEqual(owed(desk, "Dense retrieval wins"), ["unsigned_authorial"]);
});

coming("signedAuthorial", "so does the title of every section", () => {
  const desk = new Desk();
  desk.write("Dense retrieval is new.", { section: "one", title: "Background" });
  desk.write("Dense retrieval is old.", { section: "last", title: "Conclusion" });
  assert.deepEqual([owed(desk, "Background"), owed(desk, "Conclusion")], [["unsigned_authorial"], ["unsigned_authorial"]]);
});

coming("signedAuthorial", "the signature covers one version, and only that of a person counts", () => {
  const desk = new Desk();
  const claim = accepted(desk, "Dense retrieval wins.");
  desk.decide(claim, "sign", AGENT);
  assert.deepEqual(owed(desk, "Dense retrieval wins"), ["unsigned_authorial"]);
  desk.decide(claim, "sign");
  assert.deepEqual(owed(desk, "Dense retrieval wins"), []);
  desk.revise(claim, "Dense retrieval wins always.");
  assert.deepEqual(owed(desk, "Dense retrieval wins always"), ["unsigned_authorial"]);
});

coming("signedAuthorial", "no policy weakens it", () => {
  const desk = new Desk({ policy: { human: { sign_plan: false, sample_size: 0 } } });
  accepted(desk, "Dense retrieval wins.");
  assert.deepEqual(owed(desk, "Dense retrieval wins"), ["unsigned_authorial"]);
});

test("signedAuthorial: the label stays authorial, and nothing but statements of the author owes this signature", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  const quotation = accepted(desk, `{q} [[${passage} "${WHOLE}"]]`);
  accepted(desk, `{i ${quotation}} So it depends on the questions.`);
  accepted(desk, `Dense retrieval beats BM25 on open data [[${passage}]].`);
  const statement = accepted(desk, "Dense retrieval wins.");
  assert.equal(desk.label(statement), "authorial");
  assert.equal(desk.places("Dense retrieval wins")[0]!.isInManuscript, true);
  assert.deepEqual([owed(desk, "On the news questions it reaches"), owed(desk, "So it depends"), owed(desk, "Dense retrieval beats BM25")], [[], ["unsigned_inference"], ["pending_check"]]);
  desk.decide(statement, "reject");
  assert.deepEqual(desk.places("Dense retrieval wins"), []);
  assert.equal(desk.build().obligations.some(({ claim }) => claim?.claim === desk.view.claim(statement)!.id), false);
});

// ---- rule 2: a quotation is made of whole sentences

const quoting = (text: string, words: string): [desk: Desk, problem: string, passage: Handle] => {
  const desk = new Desk();
  const [passage] = desk.paper({ text });
  return [desk, problemOf(desk.line(`{q} [[${passage} ${words}]]`)), passage!];
};
const ABBREVIATED = "Some systems, e.g. BM25 and its variants, need no training at all. Smith et al. tried them on 3.5 million questions. The Fig. 2 of their report shows what came out, and we have nothing to add to it, because our own runs gave the same picture in each of the nine languages.";

const DOTTED = "The drug lowers the number of deaths in the U.S. Veterans who took part, but nowhere else. It was well tolerated by nearly all of them, and no serious event was seen in the two years after the trial, which is longer than the time that others have looked at.";

for (const [what, text, words] of [
  ["the front of a sentence is missing", NEGATED, '"significantly improve the results for rare languages."'],
  ["the end of a sentence is missing", NEGATED, '"Pre-training on dialogues improves the accuracy of answers"'],
  ["only the full stop is missing", NEGATED, '"Our method does not significantly improve the results for rare languages"'],
  ["front and end are missing", RESULTS, '"outperforms a strong BM25 system by 9%-19% absolute"'],
  ["the second of two sentences is cut", NEGATED, '"Our method does not significantly improve the results for rare languages. Pre-training on dialogues"'],
  ["the first part of a long anchor begins too late", NEGATED, '"does not significantly improve" … "on the small corpus."'],
  ["it begins after an abbreviation, which ends no sentence", ABBREVIATED, '"BM25 and its variants, need no training at all."'],
  ["it ends with an abbreviation", ABBREVIATED, '"Some systems, e.g. BM25 and its variants, need no training at all. Smith et al."'],
  ["it ends at the point of a number", ABBREVIATED, '"Smith et al. tried them on 3.5 million"'],
  ["it ends with an abbreviation that has points inside", DOTTED, '"The drug lowers the number of deaths in the U.S."'],
  ["it begins after one", DOTTED, '"Veterans who took part, but nowhere else."'],
] as const) coming("wholeSentences", `D-ANCHOR answers cut_sentence when ${what}`, () => assert.equal(quoting(text, words)[1], "D-ANCHOR cut_sentence"));

coming("wholeSentences", "a passage that begins in the middle of a sentence has no beginning of one there", () => {
  // Longer than a passage can be and without a full stop, so the segmenter has to cut it between two words.
  const long = `It is not true, although one reads it often, that ${Array.from("abcdefghijklmnopqrstuvwxyz", (letter) => `the old and slow systems of the firm ${letter.repeat(3)} and `).join("")}dense retrieval wins on every question that anybody has asked. Nobody has shown it.`;
  const desk = new Desk();
  const passages = desk.paper({ text: long });
  assert.ok(passages.length > 1);
  const { chars } = desk.view.fragment((desk.view.resolve(passages[1]!, Infinity)!.target as { fragment: string }).fragment)!;
  const beginning = chars!.join("").split(". Nobody")[0]!;
  assert.equal(problemOf(desk.line(`{q} [[${passages[1]} "${beginning.slice(0, 25)}" … "that anybody has asked."]]`)), "D-ANCHOR cut_sentence");
});

coming("wholeSentences", "a quotation stands alone: words that only introduce it are refused as well", () => {
  for (const frame of ["The authors report that", "Karpukhin et al. write:", "It"]) {
    const desk = new Desk();
    const [passage] = desk.paper({ text: RESULTS });
    assert.equal(problemOf(desk.line(`{q} ${frame} [[${passage} "${WHOLE}"]].`)), "D-KIND malformed_line", frame);
  }
});

test("wholeSentences: one sentence, several of them and a whole passage can be quoted", () => {
  for (const [text, words] of [
    [NEGATED, '"Our method does not significantly improve the results for rare languages."'],
    [NEGATED, '"Our method does not" … "on the small corpus."'],
    [RESULTS, `"${WHOLE}"`],
    [ABBREVIATED, '"Some systems, e.g. BM25 and its variants, need no training at all."'],
    [ABBREVIATED, '"Smith et al. tried them on 3.5 million questions."'],
    [WHOLE, `"${WHOLE}"`],
  ] as const) {
    const [desk, problem] = quoting(text, words);
    assert.equal(problem, "ok", words);
    assert.match(desk.build().review, /\\keraiamark\[D\]\{verified\}/);
  }
});

test("wholeSentences: the anchor of a paraphrase and an inserted number may be parts of a sentence", () => {
  const desk = new Desk();
  const [passage] = desk.paper({ text: RESULTS });
  accepted(desk, `BM25 is better on the news questions [[${passage} "reaches 63.2% while BM25 reaches 68.8%"]].`);
  accepted(desk, `It gains [[${passage} = "9%-19%"]] on open data.`);
});
