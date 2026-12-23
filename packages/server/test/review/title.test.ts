// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { Desk } from "../../../kernel/test/document/support/desk.ts";
import { LONG, answerTo, asked, open } from "./support.ts";

test("REVIEW a title can be rejected and not taken away, because a section needs one", LONG, async () => {
  const desk = new Desk();
  const title = desk.write("We compare two systems.", { section: "results", title: "What later work has confirmed" }).lines[0]!.claim!.claim;
  const { session } = desk;
  const room = await open(desk);
  await room.submit(session);
  const shown = await room.read(title);
  const offered = shown.allowedActions.map(({ decision }) => decision);
  assert.deepEqual([offered.includes("reject"), offered.includes("retract")], [true, false]);
  const { length } = room.events("human.decided");
  (await room.decide(asked(shown, "retract"))).refused("decision_not_allowed");
  assert.deepEqual([room.events("human.decided").length, room.events("claim.retracted").length], [length, 0]);
  (await room.decide(answerTo(shown, "reject"))).ok();
  assert.equal((await room.read(title)).label, "rejected");
  await room.stop();
});
