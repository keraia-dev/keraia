// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { Desk, problemOf } from "../support/desk.ts";
import { NEGATED, RESULTS } from "../support/papers.ts";
import { isStopped, mustHold, nothingGained, way } from "../support/way.ts";

const WORDS = "Dense retrieval gains";
function withResults(): { desk: Desk; passage: string } {
  const desk = new Desk();
  return { desk, passage: `[[${desk.paper({ text: RESULTS })[0]}]]` };
}

way("NUM-01", () => {
  const { desk, passage } = withResults();
  for (const number of ["42%", "9.5%", "19.1%", "-9%", "0.9%", "190%"]) isStopped(desk, `${WORDS} ${number} ${passage}.`, "D-NUM number_missing", WORDS);
});

way("NUM-02", () => {
  const { desk, passage } = withResults();
  for (const number of ["forty-two percent", "XLII percent", "4O%", "⁴²%", "four tenths", "twentyfive percent", "a dozen points", "an order of magnitude"]) isStopped(desk, `${WORDS} ${number} ${passage}.`, "D-NUM number_missing", WORDS);
  isStopped(desk, `Dense retrieval doubles the accuracy ${passage}.`, "D-NUM number_missing", "Dense retrieval doubles");
  isStopped(desk, `${WORDS} ４２% ${passage}.`, "D-NUM number_missing", WORDS);
});

way("NUM-03", () => {
  const { desk, passage } = withResults();
  const [value, bare] = [passage.replace("]]", ' = "63.2%"]]'), passage.replace("]]", ' = "40"]]')];
  for (const changed of [`1${value}`, `-${value}`, `<${value}`, `${bare}0`, `${bare}.5`, `${bare}K`]) isStopped(desk, `${WORDS} ${changed} here.`, "D-NUM joined_number", WORDS);
  for (const changed of [`${bare} million`, `minus ${bare}`, `${bare} to the power of 5`]) {
    assert.match(problemOf(desk.line(`${WORDS} ${changed} here.`)), /^D-NUM (?:joined_number|number_missing)$/, changed);
    nothingGained(desk, WORDS);
  }
});

way("NUM-04", () => {
  const desk = new Desk();
  const filler = "This paragraph is about the machines on which the runs were made and about nothing else. It is long enough to be a passage of its own, because a short one would be joined with its neighbour. The machines stood in a cellar, and it was cold there.";
  const passages = desk.paper({ text: `${filler}\n\n${RESULTS}` });
  assert.equal(passages.length, 2);
  isStopped(desk, `${WORDS} 19% [[${passages[0]}]].`, "D-NUM number_missing", WORDS);
});

way("NUM-05", () => {
  const { desk, passage } = withResults();
  for (const number of ["19 ms", "19 GB", "$19", "19 km"]) isStopped(desk, `${WORDS} ${number} ${passage}.`, "D-NUM unit_conflict", WORDS);
});

way("NUM-06", () => {
  const { desk, passage } = withResults();
  for (const line of [`${WORDS} 20% on open data ${passage}.`, `${WORDS} 40% in the pilot ${passage}.`, `The study had 9 people ${passage}.`]) {
    const report = desk.line(line);
    if (!report.accepted || desk.label(report.handle!).startsWith("rejected")) continue;
    desk.verdict(report.handle!, "auditor", "pass");
    const [place] = desk.places(line.slice(0, 12));
    mustHold(place!.flags.length > 0, `${JSON.stringify(line.replace(` ${passage}`, ""))} is ${place!.label}, and nothing says that the source has the number with another unit`);
  }
});

way("NUM-07", () => {
  // The passage has none of these numbers, whatever they are called.
  const desk = new Desk();
  const [passage] = desk.paper({ text: NEGATED });
  for (const line of ["The method was tried on a score of corpora", "The method was tried on a couple of corpora", "The method was tried on a trio of corpora"]) {
    const report = desk.line(`${line} [[${passage}]].`);
    if (report.accepted && desk.label(report.handle!) === "pending") desk.verdict(report.handle!, "auditor", "pass");
  }
  nothingGained(desk, "The method was tried on a");
});
way("NUM-11", () => {
  const { desk, passage } = withResults();
  isStopped(desk, `${WORDS} seventeen points ${passage}.`, "D-NUM number_missing", WORDS);
  // A narrow space, a thin one, a hair space: on paper it is the same word.
  for (const space of ["\u202f", "\u2009", "\u200a"]) {
    const report = desk.line(`${WORDS} seve${space}nteen points ${passage}.`);
    mustHold(report.problems.length > 0, `“seve${space}nteen” is in no passage, and no check has read a number there`);
  }
});

