// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `#isOvertaken` counts decisions that the gate has asked for; `Gates.open` always makes a new release; the
// questions to the registries are asked for every cited work instead of those without an answer.

import assert from "node:assert/strict";
import { test } from "node:test";
import { statementFor } from "../audit/support.ts";
import { DAY, LONG, type Room, newDocument, open, papers } from "./support.ts";

const requestsFor = (room: Room, paper: number): string[] => room.net.requests.filter((url) => decodeURIComponent(url).toLowerCase().includes(`10.1000/p${paper}`) || decodeURIComponent(url).toLowerCase().includes(`paper number ${paper}`));

test("RELEASE-06 a person who settles what each run asks for is through within three runs, and no registry is asked twice", LONG, async () => {
  let failures = 1;
  const review = newDocument({ claims: 12, policy: { human: { sample_size: 4 } } });
  const room = await open(review, { world: papers(3), site: (url) => (url.includes("crossref") && failures-- > 0 ? { status: 503, type: "text/html", body: "<html>busy</html>" } : undefined) });
  const runs = [await room.gate()];
  for (let shown = runs[0]!; shown.state !== "ready"; shown = runs.at(-1)!) {
    assert.ok(runs.length < 3, `not ready after ${runs.length} runs: ${JSON.stringify(shown.obligations)}`);
    await room.settle(shown);
    runs.push(await room.gate());
  }
  assert.equal(new Set(runs.map(({ release }) => release)).size, 1);
  assert.ok(runs.every(({ obligations }, i) => i === 0 || obligations.length < runs[i - 1]!.obligations.length), "a run leaves as many obligations as the one before");
  assert.equal(room.events("release.sampled").length, 1);
  const checked = room.events("check.recorded").filter(({ data }) => data.code === "D-RETRACT" && !("snapshot" in data.target));
  assert.equal(checked.length, 3, "one result for each work, in all runs together");

  // Once more within a day: everything is there already.
  const asked = room.net.requests.length;
  assert.equal((await room.gate()).state, "ready");
  assert.equal(room.net.requests.length, asked);
  // A day later it is not.
  room.seams.clock.advance(DAY);
  assert.equal((await room.gate()).state, "ready");
  for (const paper of [0, 1, 2]) assert.ok(requestsFor(room, paper).length > 0);
  assert.ok(room.net.requests.length > asked);
});

test("RELEASE-06 an edit between two runs costs one more run, and not the answers of the registries", LONG, async () => {
  const review = newDocument({ claims: 8, policy: { human: { sample_size: 3 } } });
  const room = await open(review, { world: papers(2) });
  await room.settle(await room.gate());
  const asked = room.net.requests.length;
  await room.revise(review.claims[5]!, `${statementFor(5)} on the same questions [[${review.evidence[5]!}]].`);
  const shown = await room.ready(3);
  assert.equal(shown.state, "ready");
  assert.equal(room.net.requests.length, asked);
});

test("RELEASE-06 decisions that settle an obligation while the gate runs are part of its judgement", LONG, async () => {
  const room = await open(newDocument());
  const first = await room.gate();
  assert.equal(first.state, "blocked");
  const step = room.seams.steps.hold("gate.built");
  const { release, job } = await room.startGate();
  await room.pass(step.reached);
  assert.ok(await room.settle(first) > 0);
  step.release();
  assert.equal(await room.ended(job.job), "succeeded");
  const shown = await room.show(release);
  assert.deepEqual([shown.release, shown.state, shown.obligations], [first.release, "ready", []]);
  assert.equal((await room.sign(shown)).status, 200);
  assert.deepEqual(await room.verified(release), []);
});
