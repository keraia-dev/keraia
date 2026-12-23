// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `groundChange` without one of its lines, or `#isOvertaken` always false: `ready` for a state that somebody
// has changed under the gate. `standingOfRelease` compares the hash of the document alone.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Ulid } from "@keraia/schema";
import { CHANGES, unread } from "./changes.ts";
import { DOCUMENT, LONG, copyOf, newDocument, open } from "./support.ts";

test("RELEASE-01 without a change the gate is ready, the signature succeeds, and the verifier agrees with both", LONG, async () => {
  const room = await open(newDocument());
  const shown = await room.ready();
  assert.deepEqual([shown.state, shown.obligations, shown.staleReason, shown.sample?.reviewed], ["ready", [], undefined, 3]);
  const { release } = (await room.sign(shown)).ok() as { release: { state: string } };
  assert.equal(release.state, "signed");
  assert.deepEqual(await room.verified(shown.release), []);
});

// Only one claim is drawn, so for the others nobody has asked for a decision.
const POLICY = { human: { sample_size: 1 } };

test("RELEASE-01 whatever changes while the gate runs, it is not ready and says what it was", LONG, async (t) => {
  const review = newDocument({ policy: POLICY });
  const first = await open(review);
  await first.ready();
  await first.stop();
  for (const { name, make, reason } of CHANGES) await t.test(name, LONG, async () => {
    const root = copyOf(review.root);
    const room = await open({ root }, { at: Date.UTC(2026, 11, 5, 12) });
    const step = room.seams.steps.hold("gate.built");
    const { job, release } = await room.startGate();
    await room.pass(step.reached);
    await make(room, { ...review, root, claims: unread(room, review) });
    step.release();
    assert.equal(await room.ended(job.job), "succeeded");
    const shown = await room.show(release);
    assert.deepEqual([shown.state, shown.staleReason, shown.basis, shown.obligations], ["stale", reason, undefined, []]);
    assert.equal(room.events("release.gated").at(-1)!.data.outcome, "blocked");
    const before = room.last.seq;
    (await room.sign(shown)).refused("release_stale");
    assert.equal(room.last.seq, before);
  });
});

test("RELEASE-01 whatever changes after the gate, the release turns stale with the reason", LONG, async (t) => {
  const review = newDocument({ policy: POLICY });
  const first = await open(review);
  const { release } = await first.ready();
  await first.stop();
  for (const { name, make, reason } of CHANGES) await t.test(name, LONG, async () => {
    const root = copyOf(review.root);
    const room = await open({ root }, { at: Date.UTC(2026, 11, 5, 12) });
    assert.equal((await room.show(release)).state, "ready");
    await make(room, { ...review, root, claims: unread(room, review) });
    const shown = await room.show(release);
    assert.deepEqual([shown.state, shown.staleReason, shown.basis, shown.validUntil], ["stale", reason, undefined, undefined]);
    assert.equal((await room.client.call("getDocument", { params: { document: DOCUMENT } })).ok().release!.state, "stale");
  });
});

test("RELEASE-01 while a generator works on the document, no gate starts", LONG, async () => {
  const room = await open(newDocument());
  const [session, before] = [room.view((view) => view.session), room.last.seq];
  room.act({ type: "input.received", actor: { kind: "human", username: "reader" }, session, data: { text: await room.core.blobs.store("Go on.", { class: "chat" }), mode: "queue", origin: "user" } });
  const refused = (await room.client.call("startRelease", { body: { document: DOCUMENT } })).refused("session_busy");
  assert.deepEqual(refused.details, { session });
  assert.deepEqual(room.after(before), ["input.received"]);
});

test("RELEASE-01 a second start joins the gate that runs", LONG, async () => {
  const room = await open(newDocument());
  const step = room.seams.steps.hold("gate.begin");
  const one = await room.startGate();
  await room.pass(step.reached);
  const two = await room.startGate();
  assert.deepEqual([two.changed, two.release, two.job.job, two.job.state], [false, one.release, one.job.job, "running"]);
  step.release();
  await room.ended(one.job.job);
  assert.equal(room.events("release.started").length, 1);
  assert.equal(room.events("release.gated").length, 1);
  const third = await room.startGate();
  assert.deepEqual([third.changed, third.release], [true, one.release]);
  assert.notEqual(third.job.job, one.job.job satisfies Ulid);
});
