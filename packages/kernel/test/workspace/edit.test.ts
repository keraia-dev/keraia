// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { EditError, type EditProblem, applyEdits } from "../../src/workspace/index.ts";
import { forAll } from "../support/random.ts";

const says = (code: EditProblem, edit = 0, count?: number) => (error: unknown) => {
  assert.ok(error instanceof EditError, String(error));
  assert.deepEqual([error.code, error.edit], [code, edit]);
  if (count !== undefined) assert.equal(error.count, count);
  return true;
};

describe("exact edits", () => {
  test("all refer to the text as it is, and their order does not matter", () => {
    assert.equal(applyEdits("a b c", [{ old: "c", new: "a" }, { old: "a", new: "c" }]), "c b a");
    assert.equal(applyEdits("one", [{ old: "one", new: "" }]), "");
  });

  test("an edit that is not certain changes nothing", () => {
    assert.throws(() => applyEdits("aXa", [{ old: "X", new: "Y" }, { old: "a", new: "b" }]), says("ambiguous", 1, 2));
    assert.throws(() => applyEdits("aaa", [{ old: "aa", new: "b" }]), says("ambiguous", 0, 2), "places that overlap are two places");
    assert.throws(() => applyEdits("abc", [{ old: "abd", new: "" }]), says("not_found"));
    assert.throws(() => applyEdits("abc", [{ old: "ab", new: "x" }, { old: "bc", new: "y" }]), says("overlap", 1));
    assert.throws(() => applyEdits("abc", [{ old: "", new: "x" }]), says("empty"));
    assert.throws(() => applyEdits("abc", [{ old: "b", new: "b" }]), says("no_change"));
    assert.throws(() => applyEdits("a😀", [{ old: "\ude00", new: "x" }]), says("empty"), "half of a character is no text");
  });

  test("with `all` every place is replaced, once each", () => {
    assert.equal(applyEdits("aaaa b", [{ old: "aa", new: "x" }], true), "xx b");
  });

  test("nothing is made equal that is not", () => {
    for (const [there, wanted] of [["caf\u00e9", "cafe\u0301"], ["10\u207b\u00b3", "10-3"], ["\u201cx\u201d", '"x"'], ["a\u00a0b", "a b"], ["x ", "x  "], ["\ufb01", "fi"]] as const) {
      assert.throws(() => applyEdits(there, [{ old: wanted, new: "y" }]), says("not_found"), wanted);
    }
  });

  test("a line end in `old` matches CR LF, and the file keeps its line ends", () => {
    assert.equal(applyEdits("a\r\nb\r\nc", [{ old: "a\nb", new: "x\ny\nz" }]), "x\r\ny\r\nz\r\nc");
    assert.equal(applyEdits("a\r\nb\r\n", [{ old: "b", new: "c" }]), "a\r\nc\r\n");
    assert.equal(applyEdits("a\r\nb", [{ old: "\n", new: " " }]), "a b");
    assert.equal(applyEdits("a\r\nb\nc", [{ old: "b\nc", new: "x\ny" }]), "a\r\nx\ny", "in a mixed file the new text stays as it was given");
    assert.equal(applyEdits("a\nb", [{ old: "a\r\nb", new: "c" }]), "c");
  });

  test("a mark at the beginning of the file stays", () => {
    assert.equal(applyEdits("\ufeffname,x", [{ old: "name", new: "id" }]), "\ufeffid,x");
  });

  test("property: one edit of a text without CR is what cutting and joining gives", () => {
    forAll(300, (random) => {
      const text = Array.from({ length: 40 }, () => random.pick(["a", "b", "\n", "é", "😀"])).join("");
      const points = [...text];
      const from = random.int(0, points.length - 6);
      const old = points.slice(from, from + 5).join("");
      const at = text.indexOf(old);
      if (text.indexOf(old, at + 1) !== -1) return;
      assert.equal(applyEdits(text, [{ old, new: "N" }]), `${text.slice(0, at)}N${text.slice(at + old.length)}`);
      const crlf = text.replaceAll("\n", "\r\n");
      if (text.includes("\n")) assert.equal(applyEdits(crlf, [{ old, new: "N" }]).replaceAll("\r\n", "\n"), `${text.slice(0, at)}N${text.slice(at + old.length)}`);
    });
  });
});
