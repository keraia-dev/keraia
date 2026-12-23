// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type ParsedLine, parseBody, parseLine } from "../../src/document/cm.ts";
import { forAll } from "../support/random.ts";

const ok = (line: string) => {
  const parsed = parseLine(line);
  assert.ok(parsed.ok, `${line}: ${JSON.stringify(parsed)}`);
  return parsed.line;
};
const refused = (line: string) => {
  const parsed = parseLine(line);
  return parsed.ok ? "accepted" : parsed.reason;
};
const shape = ({ kind, content }: ParsedLine) => [kind, ...content.map((node) => (node.t === "text" ? node.s : node))];

describe("one line", () => {
  test("the examples of spec 6.4", () => {
    assert.deepEqual(shape(ok('{p} Dense passage retrieval outperforms BM25 by 9 to 19 points in top-20 accuracy [[e:k3f9m "largely by 9%-19%"]].')), [
      "paraphrase", "Dense passage retrieval outperforms BM25 by 9 to 19 points in top-20 accuracy ", { t: "cite", handle: "e:k3f9m", anchor: { exact: "largely by 9%-19%" } }, ".",
    ]);
    assert.deepEqual(shape(ok('{q} The authors report that [[e:m2x7a "retrieval substantially reduces" … "in knowledge-grounded dialogue"]].')), [
      "quote", "The authors report that ", { t: "quote", handle: "e:m2x7a", anchor: { start: "retrieval substantially reduces", end: "in knowledge-grounded dialogue" } }, ".",
    ]);
    assert.deepEqual(shape(ok("We focus on open-domain question answering.")), ["authorial", "We focus on open-domain question answering."]);
    const absence = ok("{n q:7hq2w,q:7hq2x} retrieval-augmented generation evaluated on chemistry exam questions");
    assert.deepEqual([absence.kind, absence.traces, absence.content], ["absence", ["q:7hq2w", "q:7hq2x"], [{ t: "text", s: "retrieval-augmented generation evaluated on chemistry exam questions" }]]);
    const inference = ok("{i c:ab12c,c:de34f} Taken together, retrieval helps most when the corpus covers the question.");
    assert.deepEqual([inference.kind, inference.premises], ["inference", ["c:ab12c", "c:de34f"]]);
  });

  test("without a tag the markers decide: a paraphrase with them, an authorial statement without", () => {
    assert.equal(ok("Retrieval helps [[e:k3f9m]].").kind, "paraphrase");
    assert.equal(ok("{a} Retrieval helps.").kind, "authorial");
  });

  test("a value marker points at a number, and may say in which words it stands", () => {
    assert.deepEqual(shape(ok('Accuracy rises by [[e:k3f9m = "9%"]] to [[e:k3f9m = "19%" in "largely by 9%-19%"]] [[e:k3f9m]].')), [
      "paraphrase", "Accuracy rises by ", { t: "value", handle: "e:k3f9m", anchor: { exact: "9%" } }, " to ",
      { t: "value", handle: "e:k3f9m", anchor: { exact: "19%" }, within: { exact: "largely by 9%-19%" } }, " ", { t: "cite", handle: "e:k3f9m" }, ".",
    ]);
    assert.deepEqual(ok('It is [[e:k3f9m = "5" in "a first long part" ... "the last long part"]].').content[1], { t: "value", handle: "e:k3f9m", anchor: { exact: "5" }, within: { start: "a first long part", end: "the last long part" } });
  });

  test("escaped quotation marks and brackets inside an anchor are text", () => {
    assert.deepEqual(ok(String.raw`They write [[e:k3f9m "the so-called \"dense\" [[x]] retrieval"]].`).content[1], { t: "cite", handle: "e:k3f9m", anchor: { exact: 'the so-called "dense" [[x]] retrieval' } });
  });

  test("typed text keeps one character of a run of whitespace, so that nothing hides between two words", () => {
    assert.deepEqual(ok("twenty  five \u00a0 of\u2003them").content, [{ t: "text", s: "twenty five of\u2003them" }]);
  });

  test("text is stored in NFC", () => assert.deepEqual(ok("cafe\u0301").content, [{ t: "text", s: "café" }]));

  test("everything outside the grammar is refused with a reason", () => {
    const cases: [line: string, reason: string][] = [
      ["{x} text", "malformed_line"], ["{q}text", "malformed_line"], ["{Q} text", "malformed_line"], ["{p}", "malformed_line"], ["{ p} text [[e:k3f9m]]", "malformed_line"],
      ["text [[e:k3f9m", "malformed_line"], ["text ]] more", "malformed_line"], ["text [[k3f9m]]", "malformed_line"], ["text [[e:K3F9M]]", "malformed_line"], ["text [[e:k3f9]]", "malformed_line"],
      ["text [[e:k3f9m ]]", "malformed_line"], ["text [[e:k3f9m anchor]]", "malformed_line"], ['text [[e:k3f9m "open]]', "malformed_line"], ["text [[e:k3f9m “typographic”]]", "malformed_line"],
      ['text [[e:k3f9m "a" "b"]]', "malformed_line"], ['text [[e:k3f9m ""]]', "malformed_line"], ['text [[e:k3f9m "  "]]', "malformed_line"], ['text [[e:k3f9m = 9%]]', "malformed_line"], ['text [[e:k3f9m = "9%" … "10%"]]', "malformed_line"],
      ["text [[s:k3f9m]]", "wrong_handle_kind"], ["{n e:k3f9m} topic", "wrong_handle_kind"], ["{i q:k3f9m} text", "wrong_handle_kind"],
      ["{n} topic", "missing_trace"], ["{n q:1} topic", "malformed_line"], ["{i} text", "missing_premise"], ["{i c:ab12c c:de34f} text", "malformed_line"],
      ["{p} text without a source", "wrong_markers"], ["{a} text [[e:k3f9m]]", "wrong_markers"], ["{i c:ab12c} text [[e:k3f9m]]", "wrong_markers"], ["{n q:ab12c} text [[e:k3f9m]]", "wrong_markers"],
      ['{q} no marker', "wrong_markers"], ['{q} [[e:k3f9m "one two three"]] and [[e:k3f9m "four five six"]]', "wrong_markers"], ['{q} it is [[e:k3f9m = "9%"]]', "wrong_markers"], ["{q} they say [[e:k3f9m]]", "missing_anchor"],
      ["[[e:k3f9m]]", "malformed_line"], ["{p} . [[e:k3f9m]]", "malformed_line"], ["{a} ...", "malformed_line"], ["{n q:7hq2w}  ", "malformed_line"], ["", "malformed_line"],
      ["half a pair \ud800", "malformed_line"], ["two\nlines", "malformed_line"], ["word ".repeat(2000), "malformed_line"],
    ];
    for (const [line, reason] of cases) assert.equal(refused(line), reason, JSON.stringify(line));
  });

  test("a repeated handle in a tag is one handle", () => assert.deepEqual(ok("{i c:ab12c,c:ab12c} text").premises, ["c:ab12c"]));
});

test("a body is paragraphs of lines, separated by blank lines", () => {
  const lines = parseBody("\n\nOne.\r\nTwo.\n \n\nThree.\n").map(({ text, paragraph, ord, number }) => [text, paragraph, ord, number]);
  assert.deepEqual(lines, [["One.", 0, 0, 3], ["Two.", 0, 1, 4], ["Three.", 1, 0, 7]]);
  assert.deepEqual(parseBody(" \n "), []);
});

test("property: the parser accepts or refuses any text, and what it accepts contains no marker as text", () => {
  const pieces = ["{q}", "{p}", "{n q:7hq2w}", "{i c:ab12c}", " ", "[[", "]]", "e:k3f9m", '"', '\\"', "=", "in", "…", "...", "[[e:k3f9m]]", '[[e:k3f9m "one two three"]]', "[", "]", "word", "\\", "{", "}", "é", "😀"];
  let accepted = 0;
  forAll(4000, (random) => {
    const line = Array.from({ length: random.int(1, 9) }, () => random.pick(pieces)).join(random.pick(["", " "]));
    const parsed = parseLine(line);
    if (!parsed.ok) return;
    accepted++;
    for (const node of parsed.line.content) if (node.t === "text") assert.ok(!node.s.includes("[[") && !node.s.includes("]]"), line);
  });
  assert.ok(accepted > 300, `only ${accepted} lines were accepted`);
});
