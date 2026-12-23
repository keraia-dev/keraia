// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type Inputs, type Review, type Run, type Stored, disagreements, judge, render, reviewed } from "../src/report.ts";
import { type Sampled, fromJsonl } from "../src/sample.ts";
import { TOOLS } from "../src/tools.ts";

const EVAL = join(import.meta.dirname, "..");
const one = (id: string, truth: Sampled["truth"], chunk = 1, set: Sampled["set"] = "hallmark"): Sampled => ({ id, set, truth, kind: truth === "genuine" ? "genuine" : "invented", bib: "", chunk, sha256: "" });
const run = (tool: string, chunk: number): Run => ({ tool, version: "1", chunk, startedAt: `2026-01-0${chunk}T00:00:00.000Z`, seconds: 10, exit: 0, references: 2, answered: 2, protocol: "p", sample: "s", counted: "every request", requests: { "a.example": { sent: 4, refused: 1 } } });
const inputs: Inputs = {
  sample: [one("g1", "genuine"), one("w1", "wrong"), one("g2", "genuine", 2), one("w2", "wrong", 2)],
  outcomes: [{ tool: "check-bib", id: "g1", outcome: "fine", why: [] }, { tool: "check-bib", id: "w1", outcome: "remark", why: [] }, { tool: "check-bib", id: "g2", outcome: "wrong", why: [] }, { tool: "other", id: "g1", outcome: "wrong", why: [] }],
  runs: [run("check-bib", 1), run("check-bib", 2), run("other", 1)], reviews: [], published: {},
};

describe("the report", () => {
  test("counts a tool only on what it was asked, and everything that it was asked", () => {
    assert.deepEqual(judge(inputs, "check-bib").map(({ id, said }) => [id, said.outcome]), [["g1", "fine"], ["w1", "remark"], ["g2", "wrong"], ["w2", "undecided"]]);
    assert.deepEqual(judge(inputs, "other").map(({ id, said }) => [id, said.outcome]), [["g1", "wrong"], ["w1", "undecided"]]);
  });

  test("lists every reference on which a tool contradicts the label, and says when nobody reviewed it", () => {
    assert.deepEqual(disagreements(inputs).map(({ one: { id }, against }) => [id, against]), [["g1", ["other"]], ["w1", ["check-bib"]], ["g2", ["check-bib"]]]);
    assert.match(render(inputs), /3 references, 3 of them NOT REVIEWED/);
  });

  test("keeps the published labels in the first table and changes sides only for labels that the review calls wrong", () => {
    const reviews: Review[] = [{ id: "g2", label: "wrong", because: "another year", evidence: ["https://example.org/a"] }, { id: "w1", label: "open", because: "?", evidence: [] }];
    const truth = reviewed(reviews);
    assert.deepEqual(inputs.sample.map((item) => truth(item)), ["genuine", "wrong", "wrong", "wrong"]);
    const text = render({ ...inputs, reviews });
    const [first, second] = text.split("After the review");
    assert.match(first!, /\| check-bib \| 0\.0 \[0\.0, 65\.8\] \(0\/2\) \| 1\/2 \| 1\/2 \| 50\.0 \[9\.5, 90\.5\] \(1\/2\) \|/);
    assert.match(second!, /\| check-bib \| 33\.3 \[6\.1, 79\.2\] \(1\/3\) \| 1\/3 \| 1\/3 \| 0\.0 \[0\.0, 79\.3\] \(0\/1\) \|/);
    assert.match(text, /- `g2` \(HALLMARK, labelled genuine\): another year \[1\]\(https:\/\/example\.org\/a\)/);
  });

  test("adds up time and requests over all bibliographies", () => {
    assert.match(render(inputs), /\| check-bib \| 4 \| 5\.0 \| 2\.0 \| 25\.0% \| a\.example 8 \(2\) \|/);
  });
});

const results = join(EVAL, "results");
for (const name of existsSync(results) ? readdirSync(results).filter((folder) => existsSync(join(results, folder, "runs.json"))) : []) describe(`the results of ${name}`, () => {
  const read = (file: string) => readFileSync(join(results, name, file), "utf8");
  const lines = <T>(file: string) => read(file).split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as T);
  const sample = fromJsonl(readFileSync(join(EVAL, "data/sample.jsonl"), "utf8"));
  const stored: Inputs = { sample, outcomes: lines<Stored>("outcomes.jsonl"), runs: JSON.parse(read("runs.json")) as Run[], reviews: lines<Review>("review.jsonl"), published: JSON.parse(readFileSync(join(EVAL, "data/published-badalova-mayr.json"), "utf8")) as Inputs["published"] };

  test("the tables follow from what is stored, and nobody edited them", () => assert.equal(read("report.md"), render(stored)));

  test("every disagreement was reviewed, with evidence for each label that is called wrong", () => {
    const found = disagreements(stored).map(({ one: { id } }) => id).sort();
    assert.deepEqual(found.filter((id) => !stored.reviews.some((review) => review.id === id)), []);
    assert.equal(new Set(stored.reviews.map(({ id }) => id)).size, stored.reviews.length);
    for (const { id, label, because, evidence } of stored.reviews) assert.ok(["right", "wrong", "open"].includes(label) && because.length > 10 && (label !== "wrong" || evidence.length > 0), id);
  });

  test("every tool got what the protocol gives it, under the protocol and the sample of this folder", () => {
    for (const { name: tool, version, chunks } of TOOLS) {
      const own = stored.runs.filter((one) => one.tool === tool);
      assert.deepEqual(own.map(({ chunk }) => chunk).sort(), chunks ?? [1, 2, 3, 4, 5, 6, 7, 8], tool);
      assert.ok(own.every((one) => one.version === version), tool);
    }
    assert.equal(new Set(stored.runs.map(({ protocol, sample: used }) => `${protocol} ${used}`)).size, 1);
    assert.equal(new Set(stored.runs.map(({ code }) => code).filter((code) => code !== undefined)).size, 1);
  });
});
