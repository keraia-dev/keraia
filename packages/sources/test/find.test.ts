// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { SourceId } from "@keraia/schema";
import { FragmentIndex } from "../src/index.ts";

const index = (...texts: [id: string, source: SourceId, text: string][]) => { const all = new FragmentIndex(); for (const [id, source, text] of texts) all.add({ fragment: id, source, text }); return all; };
const CORPUS = index(
  ["f1", "doi:10.1000/a", "The model reaches 92.3 F1 on the retrieval benchmark."], ["f2", "doi:10.1000/a", "We train every model for ten epochs with dropout."],
  ["f3", "doi:10.1000/b", "Dropout prevents co-adaptation; dropout is applied to hidden units."], ["f4", "doi:10.1000/b", "Kolmogorov's inequality bounds the maximum."],
);
const found = (query: string, options = {}) => CORPUS.find(query, options).map(({ fragment }) => fragment);

describe("the index of fragments", () => {
  test("ranks by how much a fragment is about the query", () => {
    assert.deepEqual(found("dropout"), ["f3", "f2"]);
    assert.deepEqual(found("retrieval models"), ["f1", "f2"]);
    assert.deepEqual(found("KOLMOGOROV’S inequalities"), ["f4"]);
    assert.deepEqual(found("quantum"), []);
    assert.deepEqual(found("  "), []);
  });

  test("a short fragment about the query comes before a long one that mentions it", () => {
    const texts = index(["a", "doi:10.1000/a", `entropy ${"and many other things ".repeat(20)}`], ["b", "doi:10.1000/a", "entropy of a source"]);
    assert.deepEqual(texts.find("entropy").map(({ fragment }) => fragment), ["b", "a"]);
  });

  test("finds words in scripts that do not separate them", () => {
    const papers = index(["a", "doi:10.1000/a", "我们提出一种新的注意力机制。"], ["b", "doi:10.1000/b", "本文研究数论中的素数分布。"], ["c", "doi:10.1000/c", "注意されたい"]);
    assert.deepEqual([papers.find("注意力").map(({ fragment }) => fragment), papers.find("素数").map(({ fragment }) => fragment)], [["a", "c"], ["b"]]);
  });

  test("can be limited to sources and to a number of hits", () => {
    assert.deepEqual(found("dropout", { sources: ["doi:10.1000/a"] }), ["f2"]);
    assert.deepEqual(found("dropout", { limit: 1 }), ["f3"]);
  });

  test("the order of adding does not matter, and equal hits come by ID", () => {
    const texts: [string, SourceId, string][] = [["b", "doi:10.1000/b", "same words here"], ["a", "doi:10.1000/a", "same words here"], ["c", "doi:10.1000/c", "other words"]];
    assert.deepEqual(index(...texts).find("same words"), index(...texts.toReversed()).find("same words"));
    assert.deepEqual(index(...texts).find("same").map(({ fragment }) => fragment), ["a", "b"]);
  });

  test("a fragment counts once, however often it is added", () => {
    const twice = index(["a", "doi:10.1000/a", "alpha beta"], ["a", "doi:10.1000/a", "alpha beta"], ["b", "doi:10.1000/a", "gamma"]);
    assert.deepEqual(twice.find("alpha"), index(["a", "doi:10.1000/a", "alpha beta"], ["b", "doi:10.1000/a", "gamma"]).find("alpha"));
  });
});
