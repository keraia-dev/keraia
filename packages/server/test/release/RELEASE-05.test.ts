// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `sampleOf` counts only the last draw, or only claims that are still verified; `Gates.open` gives every run a
// release of its own, so that each of them draws again.

import assert from "node:assert/strict";
import { test } from "node:test";
import { residualError } from "@keraia/kernel/release";
import { honest, statementFor, undecided, verifiers } from "../audit/support.ts";
import { LONG, newDocument, open } from "./support.ts";

test("RELEASE-05 decisions on the sample do not draw it again, and the errors that were found stay in the bound", LONG, async () => {
  const review = newDocument({ claims: 8, policy: { human: { sample_size: 5 } } });
  const room = await open(review);
  const first = await room.gate();
  assert.deepEqual([first.sample?.population, first.sample?.claims.length, first.sample?.reviewed, first.report.residual.bound], [8, 5, 0, null]);
  assert.deepEqual(new Set(first.obligations.filter(({ code }) => code === "sample_unreviewed").map(({ claim }) => claim!.claim)), new Set(first.sample!.claims.map(({ claim }) => claim)));
  // Every drawn claim is work for a person, and is shown as that.
  const queue = (await room.client.call("listQueue", { params: {} })).ok().items.filter(({ kind }) => kind === "sample");
  assert.deepEqual(new Set(queue.map(({ claim }) => claim!.claim)), new Set(first.sample!.claims.map(({ claim }) => claim)));

  const drawn = first.sample!.claims;
  for (const [i, { claim }] of drawn.entries()) await room.decide(claim, i < 2 ? "reject" : "sign");
  const second = await room.ready(2);
  assert.equal(second.release, first.release);
  assert.deepEqual(second.sample, { population: 8, claims: drawn, reviewed: 5, errors: 2 });
  assert.deepEqual(second.report.residual, residualError(2, 5));
  assert.equal(room.events("release.sampled").length, 1);
  (await room.sign(second)).ok();
  assert.deepEqual(await room.verified(second.release), []);
});

test("RELEASE-05 a claim that the auditor confirms later is added to the sample and takes nothing out of it", LONG, async () => {
  const review = newDocument({ claims: 6, policy: { human: { sample_size: 3 } } });
  const room = await open(review);
  const first = await room.gate();
  await room.decide(first.sample!.claims[0]!.claim, "reject");
  for (const { claim } of first.sample!.claims.slice(1)) await room.decide(claim, "sign");
  // The text changes, so this is another release. The earlier one keeps its sample and its errors.
  await room.write([`${statementFor(1)} on every question [[${review.evidence[1]!}]].`]);
  const second = await room.ready(4);
  assert.notEqual(second.release, first.release);
  const [old, now] = [await room.show(first.release), await room.show(second.release)];
  assert.deepEqual([old.sample!.claims, old.sample!.errors, old.sample!.reviewed], [first.sample!.claims, 1, 3]);
  assert.equal(new Set(now.sample!.claims.map(({ claim }) => claim)).size, now.sample!.claims.length);
  assert.ok(now.sample!.claims.length > 0 && now.sample!.claims.every(({ claim }) => !first.sample!.claims.some((known) => known.claim === claim)), "a person is asked twice about the same claim");
  (await room.sign(second)).ok();
  assert.deepEqual(await room.verified(second.release), []);
});

test("RELEASE-05 another draw of the same release comes on top of the first", LONG, async () => {
  let isSilent = true;
  const review = newDocument({ claims: 8, policy: { human: { sample_size: 4 } } });
  // One claim has no verdict at first, and nobody has drawn from the others before it has one.
  const room = await open(review, { models: verifiers({ judge: (question) => (isSilent && question.statement.includes("R7 ") ? undecided() : honest(question)) }) });
  const first = await room.gate();
  assert.equal(first.state, "blocked");
  isSilent = false;
  const shown = await room.ready(4);
  const draws = room.events("release.sampled").map(({ data }) => data);
  assert.equal(draws.reduce((sum, { claims }) => sum + claims.length, 0), shown.sample!.claims.length);
  assert.equal(draws.reduce((sum, { population }) => sum + population.length, 0), shown.sample!.population);
  (await room.sign(shown)).ok();
  assert.deepEqual(await room.verified(shown.release), []);
});
