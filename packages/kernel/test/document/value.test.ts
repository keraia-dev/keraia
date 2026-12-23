// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Anchor } from "@keraia/schema";
import { numberTokens } from "../../src/document/numbers.ts";
import { insideWord } from "../../src/document/text.ts";
import { locateValue } from "../../src/document/value.ts";
import { forAll } from "../support/random.ts";

const point = (text: string, value: string, within?: Anchor) => {
  const chars = [...text.normalize("NFC")];
  const found = locateValue(chars, numberTokens(chars), value, within);
  return found.ok ? chars.slice(found.span.start, found.span.end).join("") : found.reason;
};

describe("a value marker", () => {
  test("takes a whole number expression that occurs once", () => {
    const text = "It outperforms BM25 largely by 9%-19% absolute, in ≤ 5 ms, at −0.3 points, for $3 million, with 0.85 ± 0.02 and twenty-five percent.";
    for (const value of ["9%", "19%", "9%-19%", "≤ 5 ms", "−0.3 points", "$3 million", "0.85 ± 0.02", "twenty-five percent"]) assert.equal(point(text, value), value, value);
  });

  test("does not cut a number loose from what changes it", () => {
    const text = "It outperforms BM25 largely by 9%-19% absolute, in ≤ 5 ms, at −0.3 points, for $3 million, over 3.2 × 10⁻⁵ of 175B tokens.";
    for (const value of ["9", "19", "5 ms", "0.3 points", "3", "$3", "3 million", "3.2", "10⁻⁵", "175", "25"]) assert.equal(point(text, value), "incomplete_number", value);
  });

  test("digits grouped by spaces are one value, and the columns of a longer row are several", () => {
    const text = "It takes 4 686 lines and two and a half hours; base 12 768 12 3072.";
    for (const value of ["4 686", "4  686", "two and a half hours", "768", "12 768 12 3072"]) assert.equal(point(text, value), value.replace("  ", " "), value);
    for (const value of ["4", "686", "686 lines", "two", "two and a half", "a half hours"]) assert.notEqual(point(text, value), value, value);
  });

  test("the edges: the first and the last number of a text, or of the words around it", () => {
    assert.deepEqual(["71.2", "80"].map((value) => point("71.2 is less than 80", value)), ["71.2", "80"]);
    const text = "It won in 7 of 8 settings, then in 7 of 9, between 5 and 6, since the 1990s.";
    assert.deepEqual([point(text, "7", { exact: "7 of 8 settings" }), point(text, "9", { exact: "then in 7 of 9" })], ["7", "9"]);
    assert.deepEqual(["5 and 6", "5", "6", "1990s", "7 of 8", "8 settings, then in 7"].map((value) => point(text, value)), ["5 and 6", "5", "6", "1990s", "incomplete_number", "incomplete_number"]);
  });

  test("the first number of a range is not cut loose from its unit or magnitude at the end", () => {
    const text = "It takes 5 to 10 ms for 2-3 million users, half a million of them new, after an hour and a half.";
    for (const value of ["5 to 10 ms", "10 ms", "2-3 million", "3 million", "half a million", "an hour and a half"]) assert.equal(point(text, value), value, value);
    for (const value of ["5", "2"]) assert.equal(point(text, value), "incomplete_number", value);
    for (const value of ["a million", "million", "half", "a half", "an hour"]) assert.equal(point(text, value), "not_a_number", value);
  });

  test("a plus sign belongs to its number like a minus sign", () => {
    const text = "It gains +5.2 points (+3.1%) for +$4 at ≥-3 and ≤ +7, from −8 to +9, while 2+6 stay.";
    for (const value of ["+5.2 points", "+3.1%", "+$4", "≥-3", "≤ +7", "−8 to +9", "6"]) assert.equal(point(text, value), value, value);
    for (const value of ["5.2 points", "3.1%", "$4", "3", "-3", "7", "+7", "9"]) assert.equal(point(text, value), "incomplete_number", value);
  });

  test("only numbers: words of the source belong into a quotation", () => {
    for (const value of ["largely by", "absolute", "9%-19% absolute", "BM25"]) assert.notEqual(point("BM25 loses largely by 9%-19% absolute", value), value, value);
    assert.equal(point("it loses largely", "largely"), "not_a_number");
    assert.equal(point("by 9%", "8%"), "anchor_not_found");
  });

  test("an ambiguous number needs the words around it", () => {
    const text = "Accuracy is 71.2 on dev, F1 is 71.2 on test, and recall is 80 here and 80 there.";
    assert.equal(point(text, "71.2"), "anchor_ambiguous");
    assert.equal(point(text, "71.2", { exact: "F1 is 71.2 on test" }), "71.2");
    assert.equal(point(text, "80", { exact: "recall is 80 here and 80 there" }), "anchor_ambiguous");
    assert.equal(point(text, "80", { exact: "71.2 on" }), "anchor_too_short");
    assert.equal(point("is 7 on the left side; is 7 on the left side", "7", { exact: "is 7 on the left side" }), "anchor_ambiguous");
  });

  test("property: the result is a slice that spells the value, on number boundaries, and there is no other", () => {
    const pieces = ["9", "19%", "5 ms", "−3", "≤", "$", "0.5", "10⁻³", "±", "-", "–", " ", "  ", "to", "million", "K", "BM25", ",", ".", "(", ")", "two", "%"];
    let hits = 0;
    forAll(3000, (random) => {
      const chars = [...Array.from({ length: random.int(1, 9) }, () => random.pick(pieces)).join(random.pick(["", " "]))];
      const tokens = numberTokens(chars);
      if (tokens.length === 0) return;
      const token = random.pick(tokens);
      const value = chars.slice(token.from + (random.next() < 0.2 ? 1 : 0), token.to).join("");
      const found = locateValue(chars, tokens, value);
      if (!found.ok) return;
      hits++;
      const { start, end } = found.span;
      assert.equal(chars.slice(start, end).join("").replaceAll(/\s+/g, " "), value.trim().replaceAll(/\s+/g, " "));
      assert.ok(!insideWord(chars, start) && !insideWord(chars, end));
      assert.ok(tokens.some(({ from }) => from === start) && tokens.some(({ to }) => to === end));
    });
    assert.ok(hits > 500, String(hits));
  });
});
