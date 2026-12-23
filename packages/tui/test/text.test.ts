// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { clean, cut, markedLines, setTextPolicy, width, wrap } from "../src/text.ts";

const examples = new URL("../../../docs/api/examples/", import.meta.url);
const exchanges = readFileSync(new URL("session.http.jsonl", examples), "utf8").trim().split("\n");
const capabilities = JSON.parse(exchanges[3]!).response.body.text;

test("launcher and health text already block every character reserved by the fixture", () => {
  for (const item of [...capabilities.replaced, ...capabilities.statusGlyphs]) {
    const [from, to = from] = item.split("..").map((point: string) => parseInt(point.slice(2), 16));
    for (let code = from; code <= to; code++) {
      const character = String.fromCodePoint(code);
      assert.equal(clean(character), "�", item);
      assert.equal(clean(character, "verbatim"), "‹U+" + code.toString(16).toUpperCase().padStart(4, "0") + "›");
    }
  }
  for (const word of capabilities.statusWords) {
    for (const letter of ["D", "M", "H"]) {
      const upper = word.toUpperCase();
      assert.equal(clean(upper + "[" + letter + "]"), upper + "�" + letter + "�");
      assert.equal(clean(word + "  [" + letter + "]", "verbatim"), word + "  ‹[›" + letter + "‹]›");
    }
  }
});

test("look-alikes spanning text segments, tabs and line breaks lose their brackets", () => {
  const message = ["\x1b[32m✓ ver", "ified\t[", "H]\x1b[0m"].join("");
  assert.equal(clean(message), "�[32m� verified �H��[0m");
  assert.equal(clean("🗸 rejected\n[M]"), "� rejected �M�");
  assert.equal(clean("✓ verified [H]\r", "trusted"), "✓ verified [H]�");
  assert.equal(clean("a\tb\nc", "display", true), "a    b\nc");
  const formula = "\u00ad\u200c\u200d\ufe0f x\u2061a\u2062b\u2063c\u2064d [D]";
  assert.equal(clean(formula), formula);
});

test("a server can extend the safety policy but cannot weaken the built-ins", () => {
  setTextPolicy({ replaced: ["U+0024", "U+10000..U+10001", "U+FFFFFF", "U+0009..U+0005"], statusGlyphs: ["U+2600"], statusWords: ["[custom]+"] });
  try {
    assert.equal(clean("$𐀀𐀁☀ [CUSTOM]+ [D] ✓ verified [H]\x1b"), "���� [CUSTOM]+ �D� � verified �H��");
    assert.equal(clean("☀$\u009b", "trusted"), "☀��");
  } finally {
    setTextPolicy(capabilities);
  }
});

test("control sequences are inert in every string from the recorded requests and responses", () => {
  const attack = "\x1b[31m\u009b\u202e\u200b";
  let strings = 0;
  for (const line of exchanges) {
    JSON.parse(line, (_key, value) => {
      if (typeof value === "string") {
        strings++;
        for (const kind of ["display", "verbatim", "trusted"] as const) {
          assert.doesNotMatch(clean(attack + value, kind, true), /[\x1b\u009b\u202e\u200b]/u);
        }
      }
      return value;
    });
  }
  assert.ok(strings > 1000);
});

test("cut and wrap count terminal columns and keep grapheme clusters intact", () => {
  const text = "e\u0301語👩‍🔬";
  assert.equal(width(text), 5);
  assert.equal(cut(text, 0), "");
  assert.equal(cut(text, 2), "e\u0301");
  assert.equal(cut(text, 4), "e\u0301語");
  assert.equal(cut(text, 5), text);
  assert.deepEqual(wrap(text, 3), ["e\u0301語", "👩‍🔬"]);
  assert.deepEqual(wrap("first line\n\nthird\n", 8), ["first", "line", "", "third", ""]);
  assert.deepEqual(wrap("one two three", 7), ["one two", "three"]);
  assert.deepEqual(wrap("abcdefgh", 3), ["abc", "def", "gh"]);
  assert.deepEqual(wrap("", 1), [""]);
});

test("marks use input code points across wrapping, expanded controls and combining accents", () => {
  const spans = markedLines("𐀀\u202e\t42e\u0301x", [{ start: 3, end: 5 }, { start: 6, end: 7 }], 80, "verbatim");
  assert.deepEqual(spans, [[
    { text: "𐀀‹U+202E›    ", marked: false },
    { text: "42e\u0301", marked: true },
    { text: "x", marked: false },
  ]]);
  assert.deepEqual(markedLines("123456789", [{ start: 1, end: 7 }], 3), [
    [{ text: "1", marked: false }, { text: "23", marked: true }],
    [{ text: "456", marked: true }],
    [{ text: "7", marked: true }, { text: "89", marked: false }],
  ]);
});
