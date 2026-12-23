// SPDX-License-Identifier: AGPL-3.0-only

// That D-MOVE and the count of attempts leave people out is a law of the kernel. Here it holds up to the answer of the API.
// Mutation: `moveProblem` does not ask who the author is (kernel, checks.ts); then the edit is `claim_checks_failed`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { parkClaim } from "@keraia/kernel/document";
import { Desk, LONG, TEXT, agree, labelOf, open } from "./support.ts";

test("REVIEW-11 a person corrects a claim that the agent has used up its attempts on, and the agent still may not", LONG, async () => {
  const desk = new Desk({ auditor: true });
  const [evidence] = desk.paper({ text: TEXT, section: "results" });
  const others = desk.write([`It is good [[${evidence}]].`, `It is great [[${evidence}]].`, `It is best [[${evidence}]].`].join("\n")).lines.slice(-3).map(({ handle }) => handle!);
  for (const handle of others) desk.verdict(handle, "M-SUPPORT-CHECK", "fail");
  const { session } = desk;
  const [parked, second] = others.map((handle) => desk.view.claim(handle)!.id);
  parkClaim(desk, { session, claim: others[0]! });
  const room = await open(desk);
  await room.settled();
  assert.equal((await room.read(parked!)).state, "parked");
  assert.deepEqual(await room.queueOf(parked!), ["parked"], "it waits for a person before the document is handed in");

  const attempts = async () => (await room.read(second!)).attempts;
  const before = await attempts();
  const edited = (await room.client.call("editClaim", { params: { claim: parked! }, body: { version: 1, cm: `It is better [[${evidence}]].` } })).ok();
  // Right because a person wrote it? No: it is audited like any other.
  assert.deepEqual([edited.claim.version, edited.claim.state, labelOf(edited.claim)], [2, "active", "pending"]);
  assert.deepEqual(await attempts(), before, "the edit counts as an attempt of the agent, or has set the count back");
  const report = await room.revise(session, others[1]!, `It is fine [[${evidence}]].`);
  assert.deepEqual([report.recorded, report.lines[0]!.problems.map(({ code, reason }) => `${code} ${reason}`)], [false, ["D-MOVE attempts_exhausted"]]);
  await agree(room);
  await room.stop();
});
