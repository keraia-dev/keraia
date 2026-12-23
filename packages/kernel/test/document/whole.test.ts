// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { TextStructure } from "@keraia/schema";
import { segment } from "../../src/document/segment.ts";
import { isWhole, pointsBack, sentencesIn } from "../../src/document/whole.ts";
import { forAll } from "../support/random.ts";

const NONE: TextStructure = { pages: [], sections: [], references: null, citations: [] };

/** Whether the words between `‹` and `›` are whole sentences of the text around them. */
function whole(marked: string, structure: Partial<TextStructure> = {}): boolean {
  const start = [...marked].indexOf("‹");
  const chars = [...marked].filter((c) => c !== "‹" && c !== "›");
  const end = [...marked].indexOf("›") - 1;
  assert.ok(start >= 0 && end > start, marked);
  return isWhole(chars, { ...NONE, ...structure }, start, end);
}
const at = (text: string, piece: string) => [...text.slice(0, text.indexOf(piece))].length;

test("a whole sentence is one, several, or all of a text", () => {
  for (const text of [
    "‹It wins.›", "‹It wins. We like it.›", "We tried it. ‹It wins.› We like it.", "We tried it.\n‹It wins\nby far.›\nWe like it.", "Is it new? ‹It wins.› We like it.",
    "We tried it. ‹Does it win?› We think so.", "We tried it. ‹“It wins.”› We like it.", "We tried it. ‹(It wins.)› We like it.", "We tried it. ‹It wins [3].› We like it.",
    "It gains 63.2. ‹We like it.›", "It needs 5 ms. ‹We like it.›", "It runs at 2.5 m/s. ‹We like it.›", "They had 10 mg/kg. ‹We like it.›", "‹They had 0.5 µg/L.› We like it.", "It gains 5 %. ‹We like it.›", "We do it in the end. ‹We like it.›", "We tried it. ‹It holds for [0, 1).› We like it.",
    "Smith et al. tried it, e.g. with BM25. ‹It wins.›", "We tried it. ‹It wins, as Dr. Smith said.›", "We have a) a retriever and b) a reader. ‹It wins.›", "我们试过了。‹它赢了。›我们喜欢它。", "हमने कोशिश की। ‹यह जीतता है।› हम खुश हैं।",
    // Marks of notes and references behind the full stop belong to neither sentence, and may be taken along.
    "We tried it.³ ‹It wins.›¹²,¹³ We like it.", "We tried it.[1, 2] ‹It wins.[3]› We like it.", "We tried it.* ‹It wins.†›",
  ]) assert.ok(whole(text), text);
});

test("a sentence without its beginning or its end is not whole", () => {
  for (const text of [
    "We do not know whether ‹it wins.›", "It is wrong that ‹Dense retrieval wins.›", "We conclude: ‹Dense retrieval wins.›", "We say so; ‹Dense retrieval wins.›", "They lose, ‹but it wins.›", "It is ‹It wins.›",
    "‹It wins› on one question.", "‹It wins›.", "‹It wins. We like› it.", "‹It wins,› they say.", "‹It wins:› never.", "‹It wins.›5 of them.", "‹It wins.›org is down.",
    "They ‹It wins. We like it.›", "It is by Smith/J. ‹Doe wins.›", "It is by Smith/Dr. ‹Doe wins.›", "We tried it. it ‹wins on every question.›", "We tried it. ‹it wins.›",
  ]) assert.ok(!whole(text), text);
});

test("where a stop may be that of an abbreviation, no sentence ends and none begins", () => {
  for (const short of ["U.S.", "Ph.D.", "e.g.", "i. e.", "J.", "Dr.", "Prof.", "St.", "vs.", "cf.", "et al.", "etc.", "approx.", "incl.", "No.", "Fig.", "Figs.", "Eq.", "Sect.", "Sec.", "Alg.", "Univ.", "Inc.", "Sept.", "bzw.", "z. B.", "Nr.", "vgl.", "Abb.", "usw.", "рис.", "Yahoo!", "n!"]) {
    for (const text of [`We tried it in the ${short} ‹Dense retrieval wins.›`, `‹We tried it in the ${short}› Dense retrieval wins.`]) assert.ok(!whole(text), text);
    assert.ok(whole(`‹We tried it in the ${short} Dense retrieval wins.›`), short);
  }
  for (const text of ["‹We need approx.› 40 of them.", "‹The answer is no.› 5 of them.", "It is untrue that ... ‹Dense retrieval wins.›", "It is untrue that […] ‹Dense retrieval wins.›", "It is untrue… ‹Dense retrieval wins.›", "The system (?) ‹Dense retrieval wins.›"]) assert.ok(!whole(text), text);
});

test("space at the edges changes nothing", () => {
  assert.ok(whole("We tried it.‹ It wins. ›We like it."));
  for (const text of ["We tried it.‹ it wins.› We like it.", "We found no evidence that\n\n¹ We use the code of others.\n‹\nBERT improves the results.›", "We tried it.‹  ›We like it."]) assert.ok(!whole(text), JSON.stringify(text));
});

test("a label belongs to the sentence behind it", () => {
  for (const label of ["Hypothesis 1.", "Hypothesis.", "Myth 2a.", "1.", "No.", "Never!", "Why?", "Claim."]) {
    for (const before of ["", "We tried it. ", "We tried it.³ ", "We tried it.³,⁴ ", "We tried it.†–‡ ", "We tried it.[4] ", "We tried it.[4],[5] ", "We tried it.\n\n"]) {
      assert.ok(!whole(`${before}${label} ‹Dense retrieval wins.› We like it.`), `${before}${label}`);
      // Within a paragraph "it. 1." may be the number of something, as in "No. 1", so there the label cannot be taken along.
      assert.equal(whole(`${before}‹${label} Dense retrieval wins.› We like it.`), !(before.endsWith(" ") && /^\d/.test(label)), `${before}${label}`);
    }
  }
  assert.ok(whole("We looked at the\nsystem. ‹Dense retrieval wins.›"), "the last word of a sentence in a line of its own is no label");
});

test("the year of a citation and the number of a figure are no labels, and a sentence ends behind them", () => {
  for (const end of ["(Ji et al., 2023).", "(Ji et al. 2023a).", "for Ji et al., 2023.", "by Ji et al. (2023).", "by Ji et al. [12].", "in Fig. 5.", "in FIG. 5.", "in Figs. 5a.", "(see Figs. 5–7).", "by Eq. (5).", "in Sect. 3.", "in Tab. 2."]) {
    for (const text of [`‹It wins ${end}› We like it.`, `It wins ${end} ‹We like it.›`, `It wins ${end}\n‹We like it.›`]) assert.ok(whole(text), text);
  }
  for (const text of [
    "It wins in Fig. ‹5. We like it.›", "It wins in Fig. ‹5a.› We like it.", "They lose (Ji et al., ‹2023). We like it.›", "It wins in Fig. 5. Myth. ‹We like it.›", "It is untrue, as Ji et al., ‹Dense retrieval wins.›",
    "These are wrong: 1. BM25 is slow, say Ji et al. 2. ‹Dense retrieval wins.›", "These are wrong: 1. It takes 5 sec. 2. ‹Dense retrieval wins.›",
  ]) assert.ok(!whole(text), text);
});

test("a comma belongs to the marks behind a stop only between two of them", () => {
  assert.ok(whole("We tried it.¹²,¹³ ‹It wins.[1],[2]› We like it.¹²–¹⁴"));
  for (const text of ["Nobody but “Why does it win?”, ‹Dense Retrieval Weekly has asked.›", "‹They ask “Why does it win?”›, Smith writes, and nobody answers."]) assert.ok(!whole(text), text);
});

test("a script without capitals in use has sentences, too", () => {
  assert.ok(whole("ჩვენ ვცადეთ. ‹ის იმარჯვებს.› ჩვენ მოგვწონს."));
  for (const text of ["ჩვენ ვცადეთ, რომ ‹ის იმარჯვებს.›", "ჩვენ ‹ვცადეთ. ის იმარჯვებს.›"]) assert.ok(!whole(text), text);
});

test("what is only a part of a quotation or a bracket in the source is not whole", () => {
  for (const text of [
    "We asked them. ‹“Dense retrieval wins.› It always did,” they wrote.", "They wrote: “It is new. ‹Dense retrieval wins.›” We doubt it.", "They wrote: “It is new. ‹Dense retrieval wins.”› We doubt it.",
    'They wrote: "It is new. ‹Dense retrieval wins."› We doubt it.', "We doubt much of it (it is new. ‹Dense retrieval wins.)› We go on.", "We go on. ‹(Dense retrieval wins.› We doubt it.)", "We doubt much of it (it is new. ‹Dense retrieval wins.) We go on.›", "‹We have a) a retriever and b) a reader.› It wins.", "他说：「它是新的。‹它赢了。」›我们不信。",
  ]) assert.ok(!whole(text), text);
});

describe("a page or a column that breaks off", () => {
  const page = (text: string): TextStructure["pages"] => {
    const bounds = [0, ...[...text.replaceAll(/[‹›]/g, "").matchAll(/¦/g)].map(({ index }, i) => index - i), text.replaceAll(/[‹›¦]/g, "").length];
    return bounds.slice(1).map((end, i) => [bounds[i]!, end]);
  };
  /** `¦` is where a page begins. */
  const paged = (text: string) => whole(text.replaceAll("¦", ""), { pages: page(text) });

  test("in the middle of a sentence leaves the next paragraph without a beginning", () => {
    for (const between of ["\n\n", "\n", "\n\n¦", "\n¦", "\n \n", "\n\n¹ We use the code of others.\n\n", "\n\n¹ We use the code of others.\n\n¦", "\n\nTable 1: The systems.\n\n¦Figure 2: The questions.\n\n", "\n\n12\n\n¦", "\n\n¦Dense Retrieval in Practice\n\n"]) {
      const text = `We tried it. We found no evidence that${between}‹BERT improves the results.› It is slow.`;
      assert.ok(!paged(text), JSON.stringify(text));
      assert.ok(paged(text.replace("‹", "").replace("It is", "‹It is").replace("› ", " ").concat("›")), "but the sentence behind it is whole");
    }
  });

  test("between two sentences does no harm, and one that goes on in small letters is over at its end", () => {
    for (const before of ["We tried it.\n\n", "We tried it.\n\n¦", "We tried it.³\n\n¹ We use the code of others.\n\n¦", "We found no evidence that\n\n¦it improves the results.\n\n", "We have\n\nE = mc²\n\nwhere m is the mass.\n\n"]) assert.ok(paged(`${before}‹BERT improves the results.›`), JSON.stringify(before));
  });

  test("two pages later nothing is open any more", () => {
    assert.ok(paged("We found no evidence that\n\n¦Table 1.\n\nIt has all numbers.\n\n¦‹BERT improves the results.›") === false, "the page before still counts");
    assert.ok(paged("We found no evidence that\n\n¦It has all numbers.\n\n¦It is long.\n\n‹BERT improves the results.›"));
  });

  test("an open sentence is looked for in the last 20,000 characters, however long a text without pages is", () => {
    const filled = (size: number) => `We found no evidence that\n\n${"The figure shows all systems.\n\n".repeat(Math.ceil(size / 31))}‹BERT improves the results.›`;
    assert.ok(!whole(filled(19_000)));
    assert.ok(whole(filled(21_000)));
  });

  test("a title has no full stop, and what was open before it does not go on behind it", () => {
    const titled = (text: string, ...labels: string[]) => {
      const plain = text.replaceAll(/[‹›]/g, "");
      const starts = labels.map((label) => at(plain, label.replaceAll("\n", " ")) >= 0 && plain.includes(label) ? at(plain, label) : at(plain, label.split(" ")[0]!));
      return whole(text, { sections: labels.map((label, i) => ({ start: starts[i]!, end: starts[i + 1] ?? [...plain].length, label, kind: "other" })) });
    };
    assert.ok(titled("We found no evidence that\n\n4 Results\n\n‹BERT improves the results.›", "4 Results"));
    assert.ok(titled("We found no evidence that\n\n4 Results of a\nlong study\n‹BERT improves the results.›", "4 Results of a long study"));
    assert.ok(titled("Abstract—‹BERT improves the results.› It is slow.", "Abstract"));
    assert.ok(titled("4 Results\n\nWe tried it.\n\n‹BERT improves the results.›", "4 Results"));
    assert.ok(!titled("4 Results\n\nWe found no evidence that\n\n‹BERT improves the results.›", "4 Results"));
    assert.ok(!titled("4 Wrong Results\n\n‹BERT improves the results.›", "4 Wrong"), "half of a line is no title");
  });
});

test("property: what counts as whole begins and ends with sentences that were put into the text", () => {
  const starts = ["We found no evidence that", "It is untrue that", "Nobody has shown so far that", "Dense retrieval", "Smith et al. say that", "In the U.S.", "The answer is no.", "Hypothesis 3."];
  const middles = ["BERT", "the system of J. Smith", "Fig. 2", "3.5 million questions", "“one reader”", "(the old one)", "GPT-4", "Yahoo! Answers"];
  const ends = ["improves the results", "wins on every question", "has 63.2", "needs 5 ms", "was tried", "is what we call a [mask]"];
  const breaks = [" ", " ", " ", "\n", "\n\n", "\n\n¹ We use the code of others.\n\n", "\n\nFigure 1: What we did\n\n"];
  let accepted = 0;
  forAll(1500, (random) => {
    let text = "";
    const bounds: [number, number][] = [];
    for (let n = random.int(1, 6); n > 0; n--) {
      const from = [...text].length;
      const pieces = [random.pick(starts), random.pick(middles), random.pick(ends)].flatMap((piece) => piece.split(" "));
      text += `${pieces.map((piece, i) => (i === 0 ? piece : `${random.int(0, 9) === 0 ? random.pick(breaks) : " "}${piece}`)).join("")}${random.pick([".", ".", "?", ".³", ".[4]"])}`;
      bounds.push([from, [...text].length]);
      if (n > 1) text += random.pick(breaks);
    }
    const chars = [...text];
    const bodies = [...text.matchAll(/(?:¹ We use the code of others\.|Figure 1: What we did)/g)].map(({ index, 0: found }): [number, number] => [index, index + found.length]);
    for (let tries = 0; tries < 60; tries++) {
      const [from, to] = [random.int(0, chars.length - 1), random.int(1, chars.length)];
      const [start, end] = random.int(0, 1) ? [random.pick(bounds)[0], to] : [from, random.pick(bounds)[1]];
      if (start >= end || !isWhole(chars, NONE, start, end)) continue;
      accepted++;
      const visible = start + (/^\s*/.exec(chars.slice(start, end).join(""))?.[0].length ?? 0);
      const begins = [...bounds, ...bodies].some(([first]) => first === visible);
      const over = end - (/\s*$/.exec(chars.slice(start, end).join(""))?.[0].length ?? 0);
      const stops = [...bounds, ...bodies].some(([, last]) => over <= last && /^(?:|³|\[4\])$/.test(chars.slice(over, last).join("")));
      assert.ok(begins && stops, `${JSON.stringify(chars.slice(start, end).join(""))} in ${JSON.stringify(text)}`);
    }
  });
  assert.ok(accepted > 1000, `${accepted} accepted`);
});

test("the segmenter cuts long paragraphs where sentences end, but a passage that was cut elsewhere does not begin with one", () => {
  const long = `It is not true that ${"the old and slow systems of all the firms and ".repeat(40)}dense retrieval wins. Nobody has shown it.`;
  const chars = [...long];
  const pieces = segment(long, NONE, "full_text");
  assert.ok(pieces.length > 1);
  assert.ok(!isWhole(chars, NONE, pieces[1]!.start, chars.length));
  assert.ok(isWhole(chars, NONE, 0, chars.length));
});

test("a quotation points back if its first words mean something in a sentence before it", () => {
  for (const quote of [
    "It outperforms all others for that reason alone.", "It’s better.", "It is the only method that works.", "However, the gain is small.", "They fail.", "These results are new.", "This is not so.", "That result is old.", "Their code is free.",
    "We do not know why it helps there and nowhere else.", "In all of them the gain vanishes.", "None of these differences is significant.", "Both systems fail.", "Under such conditions nothing works.", "We therefore use BM25.", "Instead, we use BM25.", "But nobody has tried.",
    "For this reason BM25 wins.", "Although they win, nobody uses them.", "So BM25 wins.", "\n It wins.", "THIS IS NEW.",
  ]) assert.ok(pointsBack(quote), quote);
  // A paper speaks of itself, "it is known" speaks of nothing, and here everything that is meant is named.
  for (const quote of [
    "In this paper we compare two systems.", "This study is the first.", "It is well known that BM25 is fast.", "It was found that neither system wins.", "It remains unclear whether BM25 wins.", "There is no gain.", "We found that dense retrieval wins.", "We know that the gain is small.",
    "Both dense and sparse retrieval win.", "Instead of BM25 we use a dense retriever.", "Those who smoke are ill more often.", "So far nobody has tried.", "Dense retrieval wins, but it is slow.", "Italy has the data.", "Thisbe wins.", "The gain vanishes when it is repeated.", "Of 40 people 9 left.", "One of the systems wins.",
  ]) assert.ok(!pointsBack(quote), quote);
});

test("the sentences of a text are counted, and no stop that may end none", () => {
  for (const [text, count] of [
    ["", 0], ["It wins", 0], ["It wins.", 1], ["It wins. We like it.", 2], ["It wins.\nWe like it (very much.) Do we?! Yes, we do…", 3], ["It wins \ufffc. We like it. \ufffc", 2], ["It gains 3.5 points. We like it: it is new; it is ours.", 2],
    ["E. T. A. Hoffmann, J. Smith and K. Lee wrote it, cf. Fig. 2 vs. Fig. 3, e.g. in the U.S. Army.", 1], ["It was better in part A. It was worse in group B. We took vitamin D.", 3], ["它赢了。我们喜欢它。（它是新的。）", 3], ["यह जीतता है। हम खुश हैं।", 2],
  ] as const) assert.equal(sentencesIn([...text]), count, text);
});
