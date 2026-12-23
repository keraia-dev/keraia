// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { TextStructure } from "@keraia/schema";
import { sha256 } from "../../src/core/index.ts";
import { extractionProblem, segment } from "../../src/document/segment.ts";
import { isSpace } from "../../src/document/text.ts";
import { forAll } from "../support/random.ts";
import { Desk } from "./support/desk.ts";

const NONE: TextStructure = { pages: [], sections: [], references: null, citations: [] };
const words = (n: number, word = "word") => Array.from({ length: n }, () => word).join(" ");
const cut = (text: string, structure: Partial<TextStructure> = {}, access: "full_text" | "abstract" | "metadata" = "full_text") => segment(text, { ...NONE, ...structure }, access);
const texts = (text: string, structure: Partial<TextStructure> = {}) => cut(text, structure).map(({ start, end }) => [...text].slice(start, end).join(""));

describe("segment", () => {
  test("the numbers of headings, figures, tables and citation marks are no numbers of the source", () => {
    const text = "5.4. Gains by 3.1 points\n\nAs Figure 8 and Tab. 2a show, 12 systems [7] gain 9%, see Eq. (6), Sec. 5.4 and pages 10.";
    const sections = [{ start: 0, end: [...text].length, label: "5.4. Gains by 3.1 points", kind: "results" as const }];
    const at = text.indexOf("[7]");
    const [fragment] = cut(text, { sections, citations: [[at, at + 3]] });
    assert.deepEqual(fragment!.numbers.map(([number]) => number), ["3.1", "Figure 8", "Tab. 2a", "12", "9", "Eq. (6)", "Sec. 5.4", "pages 10"]);
    const [appendix, data, third] = ["A.2 Setup\n\nWe use 4 of them.\n\n", "2 Data\n\nIt has 7.\n\n", "II. RELATED WORK\n\nThey have IV%."] as const;
    const headed = (label: string, start: number, piece: string) => ({ label, kind: "other" as const, start, end: start + piece.length });
    const parts = cut(appendix + data + third, { sections: [headed("A.2 Setup", 0, appendix), headed("2 Data", appendix.length, data), headed("II. RELATED WORK", appendix.length + data.length, third)] });
    assert.deepEqual(parts.map(({ numbers }) => numbers.map(([number]) => number)), [["4"], ["7"], ["IV"]]);
  });

  test("paragraphs are fragments; short ones join their neighbour inside the section", () => {
    const [long, short] = [words(60), "A short remark."];
    assert.deepEqual(texts(`${long}\n\n${long}`), [long, long]);
    assert.deepEqual(texts(`${short}\n \n${long}\n\n${short}`), [`${short}\n \n${long}\n\n${short}`]);
    const text = `${short}\n\n${long}`;
    const section = (start: number, end: number, label: string) => ({ start, end, label, kind: "other" as const });
    assert.deepEqual(texts(text, { sections: [section(0, 16, "A"), section(17, text.length, "B")] }), [short, long]);
  });

  test("a long paragraph is divided between sentences", () => {
    const sentence = `${words(20, "Sentence")} ends here.`;
    const pieces = texts(Array.from({ length: 12 }, () => sentence).join(" "));
    assert.ok(pieces.length > 1);
    for (const piece of pieces) {
      assert.ok(piece.length <= 1200, String(piece.length));
      assert.match(piece, /^Sentence.*here\.$/s);
    }
  });

  test("abbreviations, initials and decimals do not end a sentence", () => {
    const sentence = `${words(18, "Filler")} as J. Doe et al. (see Fig. 3, e.g. panel A) found 0.5 vs. 0.7 here.`;
    for (const piece of texts(Array.from({ length: 10 }, () => sentence).join(" "))) assert.match(piece, /^Filler.*here\.$/s);
  });

  test("a sentence without end is divided between words, and text without spaces at the limit", () => {
    for (const piece of texts(words(600))) assert.match(piece, /^word( word)*$/);
    assert.deepEqual(texts("检".repeat(3000)).map((piece) => piece.length), [1200, 1200, 600]);
  });

  test("no number is divided, or its halves would be numbers that the source does not state", { timeout: 60_000 }, () => {
    for (const [row, numbers] of [["10 000 pairs ", ["10000"]], ["about 5 million people ", ["5M"]], ["共有12345个样本，", ["12345"]], ["a loss of 3.2 × 10⁻⁵ ", ["3.2e-5"]], ["at ≤ 5 ms/token ", ["5"]]] as const) {
      for (let shift = 0; shift < row.length; shift++) {
        const found = cut(`${"w".repeat(shift)} ${row.repeat(200)}`);
        assert.ok(found.length > 1);
        assert.deepEqual([...new Set(found.flatMap((fragment) => fragment.numbers.map(([number]) => number)))], numbers, `${row} ${shift}`);
      }
    }
    assert.deepEqual(texts(`${"acgt".repeat(600)} 12`).map((piece) => piece.length), [1200, 1200, 2], "a word longer than a fragment is divided all the same");
  });

  test("offsets and lengths count code points", () => {
    const text = `${"😀".repeat(250)}\n\n${words(60)}`;
    assert.deepEqual(cut(text).map(({ start, end }) => [start, end]), [[0, 250], [252, 551]]);
  });

  test("records hash, numbers without citation markers, page, section and flags", () => {
    const text = `BM25 [12] is weaker by 9%-19% ${words(50)}`;
    const [fragment] = cut(text, { pages: [[0, 10], [10, text.length]], sections: [{ start: 0, end: text.length, label: "2 Related Work", kind: "related" }], citations: [[5, 9]] });
    assert.deepEqual(fragment, {
      start: 0, end: text.length, exactHash: sha256(text), numbers: [["BM25", null], ["9", "%"], ["19", "%"]], page: 1,
      section: { label: "2 Related Work", kind: "related" }, flags: ["secondary_citation", "intro_or_related"],
    });
    assert.deepEqual(cut(words(50), {}, "abstract")[0]!.flags, ["abstract_only"]);
  });

  test("a fragment says if it has characters that turn or hide others; those that shape words and formulas are no reason", () => {
    const flagsOf = (text: string) => cut(text).map(({ flags }) => flags);
    for (const c of ["\u061c", "\u200e", "\u200f", "\u202a", "\u202d", "\u202e", "\u2066", "\u2069", "\u{e0041}"]) assert.deepEqual(flagsOf(`The rate is 31${c}%13 here.`), [["hidden_text"]], c.codePointAt(0)!.toString(16));
    assert.deepEqual(flagsOf("The co\u00adoperative f\u2061(x) of \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645, \u1019\u103c\u200d and \u2764\ufe0f."), [[]]);
    const long = "A sentence of the source that has nothing to hide. ".repeat(6).trim();
    assert.deepEqual(flagsOf(`${long}\n\n${long} \u202eno\u202c`), [[], ["hidden_text"]], "only the passage that has them");
  });

  test("a section is named and not quoted: a long heading is cut", () => {
    const label = (text: string) => cut(words(60), { sections: [{ start: 0, end: 299, label: text, kind: "other" }] })[0]!.section!.label;
    assert.equal(label("😀".repeat(100)), "😀".repeat(100));
    assert.equal(label("😀".repeat(2000)), `${"😀".repeat(100)}…`);
  });

  test("the reference list is a section of its own, whatever the sections say", () => {
    const body = words(60);
    const text = `${body}\n\n${body}`;
    const [first, second] = cut(text, { sections: [{ start: 0, end: text.length, label: "5 Conclusion", kind: "conclusion" }], references: [body.length + 2, text.length] });
    assert.equal(first!.section!.kind, "conclusion");
    assert.equal(second!.section!.kind, "references");
  });

  test("a registry record is one fragment, however short", () => {
    const record = "Dense Passage Retrieval\n\nKarpukhin et al.\n\nEMNLP 2020";
    assert.deepEqual(cut(record, {}, "metadata").map(({ start, end, flags }) => [start, end, flags]), [[0, record.length, ["metadata_only"]]]);
    const long = `${words(100)}\n\n${words(400)}`;
    assert.deepEqual(cut(` ${long}\n`, {}, "metadata").map(({ start, end }) => [start, end]), [[1, long.length + 1]], "and however long");
    assert.deepEqual([...cut("", {}, "metadata"), ...cut(" \n\n ", {}, "metadata"), ...cut(" \n")], []);
  });

  test("property: fragments are ordered, disjoint, trimmed, within the limit, and cover all text", { timeout: 60_000 }, () => {
    const pieces = ["word", "A", ". ", "! ", "\n\n", "\n", " ", "é", "😀", "x\u0302", "9%", words(40), words(120), "长".repeat(300), "e.g. "];
    forAll(400, (random) => {
      const text = [...Array.from({ length: random.int(0, 30) }, () => random.pick(pieces)).join("").normalize("NFC")];
      const bounds = [...new Set([0, random.int(0, text.length), random.int(0, text.length), text.length])].sort((a, b) => a - b);
      const sections = bounds.slice(1).map((end, i) => ({ start: bounds[i]!, end, label: `S${i}`, kind: "other" as const })).filter(() => random.next() < 0.7);
      const fragments = cut(text.join(""), { sections });
      const covered = new Set<number>();
      let last = 0;
      for (const { start, end } of fragments) {
        assert.ok(start >= last && end > start && end - start <= 1200, `${start}-${end}`);
        assert.ok(!isSpace(text[start]) && !isSpace(text[end - 1]));
        for (const section of sections) assert.ok(end <= section.start || start >= section.end || (start >= section.start && end <= section.end), "a fragment stays inside one section");
        for (let i = start; i < end; i++) covered.add(i);
        last = end;
      }
      text.forEach((c, i) => assert.ok(isSpace(c) || covered.has(i), `offset ${i} is in no fragment`));
      assert.deepEqual(cut(text.join(""), { sections }), fragments);
    });
  });
});

test("what a worker returns is checked before it is used", () => {
  const good: { text: string } & TextStructure = { text: "Café one.\nTwo.", ...NONE, pages: [[0, 9], [9, 14]], sections: [{ start: 0, end: 9, label: "A", kind: "other" }] };
  assert.equal(extractionProblem(good), null);
  const bad: [Partial<typeof good>, RegExp][] = [
    [{ text: "Cafe\u0301 one.\nTwo." }, /NFC/], [{ text: "tab\there and there" }, /control/], [{ text: "a\u0000 and more text" }, /control/], [{ text: "half \ud800 pair here" }, /surrogate/],
    [{ pages: [[0, 99]] }, /pages/], [{ pages: [[5, 9], [0, 5]] }, /pages/], [{ pages: [[0, 6], [5, 9]] }, /pages/], [{ sections: [{ start: 9, end: 3, label: "A", kind: "other" }] }, /sections/],
    ...(["\u001b[31mverified", "half \ud800", "Re\u0301sume\u0301"] as const).map((label, i): [Partial<TextStructure>, RegExp] => [{ sections: [{ start: 0, end: 9, label, kind: "other" }] }, [/control/, /surrogate/, /NFC/][i]!]),
    [{ references: [3, 200] }, /references/], [{ citations: [[8, 4]] }, /citations/],
  ];
  for (const [change, message] of bad) assert.match(extractionProblem({ ...good, ...change }) ?? "accepted", message, JSON.stringify(change));
  assert.throws(() => new Desk().paper({ text: good.text, structure: { pages: [[0, 99]] } }), /cannot be used: the pages/, "nobody has to remember to ask");
});
