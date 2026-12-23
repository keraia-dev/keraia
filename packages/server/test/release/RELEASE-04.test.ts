// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `standingOfRelease` without the age, or with the absolute value of it; `noticesOf` gives nothing; the
// statement of a signed release is computed from the present state.

import assert from "node:assert/strict";
import { test } from "node:test";
import { files } from "../build/support.ts";
import { checkOf } from "../review/support.ts";
import { PAPER, newId, ofProject } from "./changes.ts";
import { DAY, GATE_HOLDS_MS, LONG, newDocument, open } from "./support.ts";

test("RELEASE-04 a gate is good for 24 hours of the wall clock, and for none before it", LONG, async (t) => {
  for (const { name, pass, state } of [
    { name: "a moment before the end", pass: GATE_HOLDS_MS - 60_000, state: "ready" },
    { name: "24 hours later", pass: GATE_HOLDS_MS, state: "stale" },
    { name: "nine days later", pass: 9 * DAY, state: "stale" },
    { name: "the clock was set back by a day", pass: -DAY, state: "stale" },
  ]) await t.test(name, LONG, async () => {
    const room = await open(newDocument());
    const ready = await room.ready();
    assert.equal(Date.parse(ready.validUntil!) - Date.parse(ready.gatedAt!), GATE_HOLDS_MS);
    room.seams.clock.jump(pass - (room.seams.clock.now() - Date.parse(ready.gatedAt!)));
    const shown = await room.show(ready.release);
    assert.deepEqual([shown.state, shown.staleReason, shown.basis], [state, ...(state === "stale" ? ["too_old", undefined] : [undefined, ready.basis])]);
    const before = room.last.seq;
    const signed = await room.sign(ready);
    if (state === "ready") {
      signed.ok();
      assert.deepEqual(await room.verified(ready.release), []);
    } else {
      assert.deepEqual(signed.refused("release_stale").details, { staleReason: "too_old" });
      assert.deepEqual(room.after(before), []);
    }
  });
});

test("RELEASE-04 a retraction that is found after the signature changes the labels and leaves the release as it was signed, with a dated notice", LONG, async () => {
  const room = await open(newDocument());
  const ready = await room.ready();
  (await room.sign(ready)).ok();
  await room.ended(room.events("release.signed")[0]!.id);
  const [signed, published] = [await room.show(ready.release), files(room.root)];
  assert.deepEqual([signed.state, signed.notices, Object.keys(published).includes("review.tex")], ["signed", [], true]);

  await room.record(ofProject({ ...checkOf(PAPER, "D-RETRACT", "pass", newId(room), ""), data: { check: newId(room), target: { source: PAPER }, code: "D-RETRACT", algorithm: "D-RETRACT@1", inputs: [], flags: ["correction"], verdict: "pass" } } as never));
  const corrected = room.last.ts;
  room.seams.clock.advance(40 * DAY);
  await room.record(ofProject(checkOf(PAPER, "D-RETRACT", "retracted", newId(room), "")));
  const retracted = room.last.ts;
  await room.record(ofProject(checkOf(PAPER, "D-RETRACT", "retracted", newId(room), "")));

  assert.ok(Object.values(room.labels()).includes("rejected D retracted"));
  const shown = await room.show(ready.release);
  assert.deepEqual(shown.notices, [{ code: "source_corrected", source: PAPER, at: corrected }, { code: "source_retracted", source: PAPER, at: retracted }]);
  assert.deepEqual({ ...shown, notices: [], cursor: "" }, { ...signed, notices: [], cursor: "" });
  assert.deepEqual(files(room.root), published);
  assert.deepEqual(await room.verified(ready.release), []);
});
