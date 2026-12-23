// SPDX-License-Identifier: AGPL-3.0-only

// Mutation: a decision with a source reaches every claim that cites it (`judge` lifts for all of `statuses`). Then the
// fifth claim and document B change, although nobody has looked at them.

import assert from "node:assert/strict";
import { test } from "node:test";
import { mixedDocument } from "../read/support.ts";
import { DENSE, LONG, answerTo, checkOf, labelOf, newId, open, secondDocument } from "./support.ts";

test("REVIEW-08 an override of four listed claims leaves the fifth, which came meanwhile, and another document as they were", LONG, async () => {
  const { desk, evidence, idOf } = mixedDocument({ auditor: false });
  const { session } = desk;
  const names = ["aa", "bb", "cc", "dd"];
  const listed = desk.write(names.map((name) => `It is better in case ${name} [[${evidence}]].`).join("\n"), { section: "limits", title: "Limits" }).lines.slice(-4).map(({ handle }) => idOf(handle!));
  const other = secondDocument(desk, evidence, `It is better here, too [[${evidence}]].`);
  const room = await open(desk);
  await room.record(checkOf(DENSE, "D-RETRACT", "offline", newId(), session));
  await room.submit(session);

  const shown = await Promise.all(listed.map((claim) => room.read(claim)));
  const before = await room.read(other);
  const decisions = shown.map((claim) => answerTo(claim, "override", { reason: "The publisher says it stands." }, ({ check }) => check === "D-RETRACT"));
  const held = room.seams.steps.hold("decision.before_commit");
  const answer = room.decide(...decisions);
  await held.reached;
  const { lines } = await room.write(session, "limits", `It is better in case ee [[${evidence}]].`);
  const fifth = lines.at(-1)!.claim!.claim;
  held.release();
  const { results } = (await answer).ok();
  assert.deepEqual(results.map(({ claim }) => claim), listed);

  assert.deepEqual(room.events("human.decided").map(({ data }) => ("claim" in data ? data.claim : "")), listed);
  for (const claim of listed) assert.ok(!(await room.read(claim)).allowedActions.some(({ decision }) => decision === "override"), "the check is lifted here");
  assert.ok((await room.read(fifth)).allowedActions.some(({ decision }) => decision === "override"), "the fifth claim was lifted, too");
  const { cursor: _, ...now } = await room.read(other);
  const { cursor: __, ...then } = before;
  assert.deepEqual(now, then, "a claim of another document has changed");
  await room.submit(session);
  assert.deepEqual(await room.queueOf(fifth), ["inconclusive"]);
  assert.equal(labelOf(await room.read(fifth)), "unverified offline");
  await room.stop();
});
