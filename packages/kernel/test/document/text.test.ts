// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { flatten } from "../../src/document/fold.ts";
import { locate } from "../../src/document/anchor.ts";
import { WHITESPACE, collapse, insideWord, tidy } from "../../src/document/text.ts";
import { forAll } from "../support/random.ts";

const at = (text: string, exact: string) => locate([...text], { exact });
const cut = (text: string, anchor: Parameters<typeof locate>[1]) => {
  const found = locate([...text], anchor);
  return found.ok ? [...text].slice(found.span.start, found.span.end).join("") : found.reason;
};

describe("whitespace", () => {
  test("is a fixed list of 25 code points, whatever the language says", () => {
    assert.equal(WHITESPACE.length, 25);
    // `\s` of JavaScript counts U+FEFF and misses U+0085; Python counts U+001C. Neither may matter.
    assert.ok(WHITESPACE.includes("\u0085") && !WHITESPACE.includes("\ufeff") && !WHITESPACE.includes("\u001c") && !WHITESPACE.includes("\u200b"));
    for (const c of WHITESPACE) assert.match(c, /\p{White_Space}/u);
    assert.equal(tidy(`\u0085a \n\u2003 b\u3000`), "a b");
    assert.equal(tidy("\ufeffa"), "\ufeffa");
  });

  test("a folded text remembers where its characters came from", () => {
    const { chars, at } = collapse([..."a \n b😀\u00a0c"]);
    assert.equal(chars.join(""), "a b😀 c");
    assert.deepEqual(at, [0, 1, 4, 5, 6, 7]);
  });
});

describe("locate", () => {
  const text = "Dense retrieval outperforms\na strong  BM25 baseline largely by 9%-19% absolute in terms of top-20 accuracy.";

  test("returns the only place whose text equals the anchor, up to whitespace", () => {
    assert.equal(cut(text, { exact: "  outperforms a strong BM25 " }), "outperforms\na strong  BM25");
    assert.equal(cut(text, { exact: "largely by 9%-19%" }), "largely by 9%-19%");
    assert.equal(cut(text, { start: "Dense retrieval outperforms", end: "largely by 9%-19%" }), "Dense retrieval outperforms\na strong  BM25 baseline largely by 9%-19%");
  });

  test("has no tolerance: a changed letter, case or dash is not found", () => {
    for (const wrong of ["largely by 9%–19%", "Largely by 9%-19%", "largely by 9%-18%", "largely by9%-19%", "strongly outperforms a baseline"]) assert.equal(cut(text, { exact: wrong }), "anchor_not_found", wrong);
  });

  test("compares after NFC and by code points", () => {
    assert.equal(cut("We thank the café owners 𝒳 today", { exact: "the cafe\u0301 owners 𝒳" }), "the café owners 𝒳");
    const found = at("😀😀 the rate of change", "the rate of change");
    assert.deepEqual(found.ok && found.span, { start: 3, end: 21 });
  });

  test("an anchor that fits twice, or is too short, points nowhere", () => {
    assert.equal(cut("the model is good and the model is bad", { exact: "the model is" }), "anchor_ambiguous");
    assert.equal(cut("aa aa aa aa aa", { exact: "aa aa aa" }), "anchor_ambiguous", "overlapping places count");
    for (const short of ["", "  ", "a strong", "accuracy."]) assert.equal(cut(text, { exact: short }), "anchor_too_short", short);
    assert.equal(cut(text, { start: "Dense retrieval outperforms", end: "accuracy" }), "anchor_too_short");
    assert.deepEqual(["strong evidence", "strong evidenc"].map((exact) => cut("There is strong evidence.", { exact })), ["strong evidence", "anchor_too_short"], "15 characters, and 14");
  });

  test("the end is the first place after the start, and the start must be unique", () => {
    const loop = "in the end we stop, then in the end we go on, and in the end we rest";
    assert.equal(cut(loop, { start: "then in the end", end: "in the end we" }), "then in the end we go on, and in the end we");
    assert.equal(cut(loop, { start: "in the end we", end: "and in the end" }), "anchor_ambiguous");
    assert.equal(cut(loop, { start: "and in the end", end: "in the end we stop" }), "anchor_not_found");
  });

  test("never cuts a word or a number: the rest would say something else", () => {
    const cases: [text: string, anchor: string][] = [
      ["Models trained with unsupervised learning improve results", "supervised learning improve results"],
      ["This gave a non-significant improvement in recall", "significant improvement in recall"],
      ["an accuracy of 19% on the test set", "9% on the test set"],
      ["a change of −0.3 points in total", "0.3 points in total"],
      ["a change of +0.3 points in total", "0.3 points in total"],
      ["we saw 1,000 people in the queue", "000 people in the queue"],
      ["a mean of 0.95 across all runs", "95 across all runs"],
      ["the estimate x\u0302 is biased here", "the estimate x"],
      ["results were statistically significantly better", "results were statistically significant"],
      ["they don't improve the results", "t improve the results"],
      ["a gain of 0.4 over the baseline", "a gain of 0"],
      ["it helps in 2/3 of the trials", "it helps in 2"],
      ["the loss fell to 3.2 × 10⁻⁵ at last", "the loss fell to 3.2"],
      ["the loss fell to 3.2 × 10⁻⁵ at last", "10⁻⁵ at last"],
      ["and we used 10 000 training pairs", "and we used 10"],
      ["and we used 10\n 000 training pairs", "000 training pairs"],
      ["it answers in 5 ms/token at most", "it answers in 5 ms"],
      ["it covers twenty five languages and more", "five languages and more"],
      ["it covers two thirds of all cases", "it covers two"],
      ["the proof takes 4 686 lines of code", "686 lines of code"],
      ["it takes two and a half hours to train", "it takes two"],
      ["it helped half a million people in total", "a million people in total"],
      ["it grew by a tenth of one percent in a year", "one percent in a year"],
      ["it takes between 5 and 10 ms per query", "it takes between 5"],
    ];
    for (const [text, anchor] of cases) assert.equal(cut(text, { exact: anchor }), "anchor_splits_word", anchor);
    assert.equal(cut("the range 9–19% in total here", { exact: "19% in total here" }), "19% in total here");
    assert.equal(cut("it takes 5 to 10 ms per query", { exact: "10 ms per query" }), "10 ms per query");
    const passage = "Models trained with unsupervised learning improve all results significantly";
    assert.equal(cut(passage, { start: "Models trained with", end: "learning improve all" }), "Models trained with unsupervised learning improve all");
    for (const [start, end] of [["Models trained with", "supervised learning improve"], ["Models trained with un", "learning improve all"], ["Models trained with", "all results significant"], ["dels trained with", "learning improve all"]] as const) {
      assert.equal(cut(passage, { start, end }), "anchor_splits_word", `${start} … ${end}`);
    }
  });

  test("scripts without spaces have no words to split", () => {
    const text = "我们提出了一种新的检索方法并在三个数据集上进行了全面的评估";
    assert.equal(cut(text, { exact: "新的检索方法并在三个数据集上进行了全面" }), "新的检索方法并在三个数据集上进行了全面");
    assert.equal(cut("我们使用BERT模型并在三个数据集上进行了评估", { exact: "BERT模型并在三个数据集上进行了" }), "BERT模型并在三个数据集上进行了", "nor where they meet another script");
    assert.equal(cut("我们在三个数据集上评估了使用BERT的模型", { exact: "们在三个数据集上评估了使用BERT" }), "们在三个数据集上评估了使用BERT");
    assert.equal(cut("ระบบนี้ดีที่สุดในการค้นคืนเอกสาร", { exact: "ระบบนี้ดีที่สุดในการค้นค" }), "anchor_splits_word", "but a mark stays with its letter");
  });

  test("a hyphen joins only what it touches on both sides", () => {
    assert.equal(cut("We note:\n-dense retrieval helps a lot", { exact: "dense retrieval helps a lot" }), "dense retrieval helps a lot");
    assert.equal(cut("They compare pre- and post-training of models", { exact: "They compare pre" }), "They compare pre");
    assert.equal(cut("They compare the pre-training of models", { exact: "They compare the pre" }), "anchor_splits_word");
  });

  test("property: whatever is found equals the anchor and is the only such place", { timeout: 60_000 }, () => {
    const words = ["a", "the", "rate", "é", "𝒳𝒳", "non-", "9%", "12.5", " ", "  ", "\n", "\u00a0", "-", "."];
    let found = 0;
    forAll(3000, (random) => {
      const text = [...Array.from({ length: random.int(4, 16) }, () => random.pick(words)).join(random.pick([" ", ""])).normalize("NFC")];
      const start = random.int(0, Math.floor(text.length / 2));
      const anchor = text.slice(start, random.int(Math.min(start + 8, text.length), text.length)).join("");
      const result = locate(text, { exact: anchor });
      if (!result.ok) return;
      found++;
      const same: number[] = [];
      for (let from = 0; from < text.length; from++) {
        for (let to = from + 1; to <= text.length; to++) {
          const piece = text.slice(from, to).join("");
          if (tidy(piece) === tidy(anchor) && !WHITESPACE.includes(text[from]!) && !WHITESPACE.includes(text[to - 1]!)) same.push(from, to);
        }
      }
      assert.deepEqual(same, [result.span.start, result.span.end]);
      assert.ok(!insideWord(text, result.span.start) && !insideWord(text, result.span.end));
    });
    assert.ok(found > 200, `only ${found} anchors were found, so the property says little`);
  });
});

test("for a pattern every code point is one unit, and what looks like a letter or a digit is one", () => {
  for (const [text, flat] of [["Smїth ά", "Smith a"], ["5 \u00b5m and 5 \u03bcm", "5 \u03bcm and 5 \u03bcm"], ["a\ufeffb\u200bc\u00add", "a\ufffcb\ufffcc\ufffcd"], ["١٩ 𝟏𝟗 １９", "19 19 19"], ["\t\u2003\u00a0", "  \u00a0"], ["😀", "\ufffc"]] as const) assert.equal(flatten([...text]), flat, text);
  assert.match(flatten(["\u{10400}"]), /^\p{L}$/u, "a letter beyond the first plane stays a letter");
});
