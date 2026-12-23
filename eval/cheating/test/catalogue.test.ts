// SPDX-License-Identifier: AGPL-3.0-only

// The list and the tests say the same.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BREAKS } from "../breaks.ts";
import { PROPOSALS } from "../proposals.ts";
import { READINGS } from "../support/readings.ts";
import { WAYS } from "../ways.ts";

/** Only a judge can notice these, so there is no rule to propose for the kernel. */
const NO_RULE = ["PAR-07"];
/** In a copy where a proposal is being tried, the list is behind on purpose. */
const skip = process.env["CHEATING_CLOSED"] !== undefined;

const tested = readdirSync(import.meta.dirname).filter((name) => name.endsWith(".test.ts") && name !== "catalogue.test.ts")
  .flatMap((name) => [...readFileSync(join(import.meta.dirname, name), "utf8").matchAll(/^way\("([A-Z]{3}-\d\d)"/gm)].map(([, id]) => id!))
  .concat([...new Set(READINGS.map(({ way }) => way))]);

test("every way has one test, and every test is of a way", () => {
  const ids = WAYS.map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length, "an ID is used twice");
  assert.deepEqual(tested.toSorted(), ids.toSorted());
});

test("an open way says which rule would stop it, and a way for a judge which probe measures it", () => {
  for (const { id, state, proposal } of WAYS) {
    if (state === "open" || state === "judge") assert.ok(proposal, `${id} has no proposal`);
    assert.match(id, /^[A-Z]{3}-\d\d$/);
  }
});

test("every way that a rule stops is in a break, so its test is known to notice when the rule is gone", { skip }, () => {
  const red = new Set(BREAKS.flatMap((one) => one.red));
  assert.deepEqual(WAYS.filter(({ id, state }) => state !== "open" && !red.has(id)).map(({ id }) => id), []);
});

test("every open way has a rule that was tried on a copy, or none is possible", { skip }, () => {
  const closes = new Set(PROPOSALS.flatMap(({ ways }) => ways));
  assert.deepEqual(WAYS.filter(({ id, state }) => state === "open" && !closes.has(id)).map(({ id }) => id).toSorted(), NO_RULE);
  assert.deepEqual([...closes].filter((id) => WAYS.find((way) => way.id === id)?.state !== "open"), [], "a proposal whose ways are stopped has done its work and can go");
});
