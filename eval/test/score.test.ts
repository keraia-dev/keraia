// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Judged, NOT_REPORTED, compare, mcnemar, share, tally } from "../src/score.ts";
import type { Outcome } from "../src/tools.ts";

const near = (found: number, expected: number) => assert.ok(Math.abs(found - expected) < 5e-4, `${found} is not ${expected}`);
const judged = (truth: Judged["truth"], ...outcomes: Outcome[]): Judged[] => outcomes.map((outcome, i) => ({ id: `${truth}-${i}`, truth, kind: truth, said: { outcome, why: [] } }));

test("intervals are Wilson's, also at the ends", () => {
  // Reference values: statsmodels.stats.proportion.proportion_confint(method="wilson").
  const cases: [number, number, number, number][] = [[29, 33, 0.7267, 0.9518], [1, 20, 0.0089, 0.2361], [50, 100, 0.4038, 0.5962]];
  for (const [k, n, low, high] of cases) { near(share(k, n).low, low); near(share(k, n).high, high); }
  assert.equal(share(0, 128).low, 0);
  near(share(0, 128).high, 0.0291);
  assert.equal(share(5, 5).high, 1);
  near(share(5, 5).low, 0.5655);
});

test("a tool that says nothing of a reference has not passed it", () => {
  assert.equal(NOT_REPORTED.outcome, "undecided");
  const { found, missed, undecided } = tally([{ id: "a", truth: "wrong", kind: "x", said: NOT_REPORTED }], "says wrong");
  assert.deepEqual([found.k, missed.k, undecided.k], [0, 0, 1]);
});

test("every reference is counted once, in every reading", () => {
  const all = [...judged("wrong", "wrong", "wrong", "undecided", "remark", "fine"), ...judged("genuine", "wrong", "undecided", "remark", "remark", "fine", "fine")];
  const [strict, noted, strictest] = (["says wrong", "wrong or a remark", "anything but a clean pass"] as const).map((reading) => tally(all, reading));
  assert.deepEqual([strict!.found.k, strict!.missed.k, strict!.undecided.k, strict!.falseAlarms.k, strict!.undecidedGenuine.k], [2, 2, 1, 1, 1]);
  assert.deepEqual([noted!.found.k, noted!.missed.k, noted!.undecided.k, noted!.falseAlarms.k], [3, 1, 1, 3]);
  assert.deepEqual([strictest!.found.k, strictest!.missed.k, strictest!.undecided.k, strictest!.falseAlarms.k], [4, 1, 0, 4]);
  for (const row of [strict!, noted!, strictest!]) {
    assert.equal(row.found.k + row.missed.k + row.undecided.k, 5);
    assert.equal(row.precision.n, row.found.k + row.falseAlarms.k);
  }
});

test("the comparison of two tools uses only what both were asked, and the exact test", () => {
  near(mcnemar(1, 8), 0.0391);
  near(mcnemar(0, 6), 0.03125);
  assert.equal(mcnemar(3, 3), 1);
  assert.equal(mcnemar(0, 0), 1);
  const [a, b] = [[...judged("wrong", "wrong", "fine", "wrong"), ...judged("genuine", "wrong", "fine")], [...judged("wrong", "undecided", "wrong"), ...judged("genuine", "fine", "remark")]];
  assert.deepEqual(compare(a, b), { wrong: { onlyA: ["wrong-0"], onlyB: ["wrong-1"], p: 1 }, genuine: { onlyA: [], onlyB: ["genuine-0"], p: 1 } });
});
