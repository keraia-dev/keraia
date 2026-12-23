// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { LocalChecker, findPython } from "../src/index.ts";
import { scoresFor } from "../src/checker.ts";
import { PATIENT, tempDir, tempProject, testPython, testSandbox } from "./support/env.ts";

const python = await testPython();
const sandbox = await testSandbox(python);
const MODEL = "factcg-deberta-v3-large";

test("a model that is not the pinned one is not loaded", PATIENT, async () => {
  const dir = tempDir();
  for (const files of [{}, { "config.json": "{}", "model.safetensors": "x", "pytorch_model.bin": "x" }]) {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const checker = new LocalChecker({ project: tempProject(), python, sandbox, model: MODEL, dir });
    const identity = await checker.identity();
    assert.ok(!identity.ok && /ModelError: \S+ (is missing in|in .* does not match its pinned hash)/.test(identity.detail), JSON.stringify(identity));
    const outcome = await checker.score([{ id: "1", claim: "a", document: "b" }], 1_000);
    assert.equal(!outcome.ok && outcome.reason, "worker_unavailable");
    await checker.close();
  }
});

test("scores that do not fit the question are refused", () => {
  const items = ["a", "b"].map((id) => ({ id, claim: "", document: "" }));
  const answer = (...pairs: [string, unknown][]) => ({ items: pairs.map(([id, score]) => ({ id, score })) });
  assert.deepEqual(scoresFor(items, answer(["a", "0.1000"], ["b", "1.0000"])), ["0.1000", "1.0000"]);
  for (const wrong of [null, {}, answer(["a", "0.1"]), answer(["b", "0.1"], ["a", "0.1"]), answer(["a", 0.1], ["b", "0.1"]), answer(["a", "1.5"], ["b", "0.1"]), answer(["a", "NaN"], ["b", "0.1"]), answer(["a", "-0"], ["b", "0.1"]), { items: [null, null] }]) assert.equal(scoresFor(items, wrong), undefined, JSON.stringify(wrong));
});

// The weights are 1.7 GB and torch is optional, so this part runs where both are installed:
//   KERAIA_CHECKER_PYTHON=…/bin/python KERAIA_CHECKER_MODEL=…/factcg-deberta-v3-large bun test packages/workers/test/checker.test.ts
const { KERAIA_CHECKER_PYTHON: executable, KERAIA_CHECKER_MODEL: dir } = process.env;
describe("the real model, in the sandbox", { skip: executable && dir ? false : "KERAIA_CHECKER_PYTHON and KERAIA_CHECKER_MODEL are not set" }, () => {
  test("tells supported from unsupported, repeats itself, and gives the numbers its authors publish", { timeout: 900_000 }, async (t) => {
    const checker = new LocalChecker({ project: tempProject(), python: await findPython(executable!), sandbox, model: MODEL, dir: dir! });
    const identity = await checker.identity();
    assert.deepEqual(identity, { ok: true, binding: { method: "minicheck", model: MODEL, revision: "0430e3509dbd28d2dff7a117c0eae25359ff3e80", weights: "sha256:379a343d1ca25c9dfe24ae149f76cc958ea4f09c00dae88bd49bbbf58c749d5e" } });
    const document = "We evaluated the method on three datasets. Accuracy rose from 71.2% to 78.9% on ELI5, while latency did not change. Larger batch sizes may improve calibration, but the difference was not statistically significant (p = 0.21).";
    const cases: [claim: string, supported: boolean][] = [
      ["The method increased accuracy on ELI5 to 78.9%.", true], ["Latency stayed the same.", true],
      ["The method decreased accuracy on ELI5.", false], ["Accuracy on ELI5 rose to 87.9%.", false], ["Larger batch sizes improve calibration.", false], ["Bananas are rich in potassium.", false],
    ];
    const items = cases.map(([claim], i) => ({ id: String(i), claim, document }));
    await checker.score(items.slice(0, 1), 600_000);
    const started = performance.now();
    const first = await checker.score(items, 600_000);
    const each = Math.round((performance.now() - started) / items.length);
    assert.ok(first.ok, JSON.stringify(first));
    t.diagnostic(`${each} ms for a pair; ${cases.map(([claim], i) => `${first.scores[i]} ${claim}`).join(" | ")}`);
    console.log(`${each} ms for a pair`, first.scores);
    for (const [i, [claim, supported]] of cases.entries()) assert.equal(Number(first.scores[i]) > 0.5, supported, `${claim}: ${first.scores[i]}`);
    assert.deepEqual(await checker.score([...items].reverse(), 600_000), { ok: true, scores: [...first.scores].reverse() }, "a score does not depend on its neighbours");
    // The README of FactCG prints 0.06528743356466293 and 0.7840349674224854.
    const published = await checker.score(["sun raises from east", "sun raises from west"].map((text, i) => ({ id: String(i), claim: "sun raises from west", document: text })), 600_000);
    assert.deepEqual(published, { ok: true, scores: ["0.0653", "0.7840"] });
    await checker.close();
  });
});
