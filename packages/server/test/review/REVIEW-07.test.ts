// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { mixedDocument } from "../read/support.ts";
import { type Decision, LONG, answerTo, ledgerOf, open, refusal } from "./support.ts";

async function scene(count: number) {
  const { desk, evidence, idOf } = mixedDocument({ auditor: false });
  const names = Array.from({ length: count }, (_, n) => `${"abcdefghij"[n % 10]}${"klmno"[Math.floor(n / 10)]}`);
  const lines = desk.write(names.map((name) => `It is better in case ${name} [[${evidence}]].`).join("\n"), { section: "limits", title: "Limits" }).lines.slice(-count);
  return { room: await open(desk), claims: lines.map(({ handle }) => idOf(handle!)), handles: lines.map(({ handle }) => handle!), evidence, session: desk.session };
}

test("REVIEW-07 thirty decisions with three conflicts record nothing and name the three, and the other twenty-seven are recorded once, also when repeated after a crash", LONG, async () => {
  const { room, claims, handles, evidence, session } = await scene(30);
  const batch: Decision[] = [];
  for (const claim of claims) batch.push(answerTo(await room.read(claim), "reject"));
  // Meanwhile one has a new version, one a decision, and one is gone.
  await room.revise(session, handles[4]!, `It is good there [[${evidence}]].`);
  (await room.decide(answerTo(await room.read(claims[11]!), "accept_unverified"))).ok();
  (await room.decide(answerTo(await room.read(claims[29]!), "retract"))).ok();
  const head = ledgerOf(room.root).length;
  const { conflicts } = refusal(await room.decide(...batch), "decision_conflict");
  assert.deepEqual(conflicts!.map(({ index, code }) => [index, code]), [[4, "version_conflict"], [11, "already_decided"], [29, "claim_not_active"]]);
  assert.deepEqual(conflicts!.map(({ current }) => current!.claim), [claims[4], claims[11], claims[29]]);
  assert.equal(ledgerOf(room.root).length, head, "a part of the batch was recorded");

  const rest = batch.filter((_, index) => !conflicts!.some((conflict) => conflict.index === index));
  const request = { body: { decisions: rest }, key: "a-batch-of-twenty-seven" };
  const first = (await room.client.call("recordDecisions", request)).ok();
  assert.deepEqual(first.results.map(({ claim, decision }) => [claim, decision]), rest.map((decision) => ["claim" in decision && decision.claim, "reject"]));
  const recorded = ledgerOf(room.root).slice(head);
  assert.deepEqual([recorded.length, new Set(recorded.map(({ command }) => command?.key)).size], [27, 1]);
  for (const place of [room, await room.crash()]) {
    const length = ledgerOf(place.root).length;
    const again = (await place.client.call("recordDecisions", request)).ok();
    assert.deepEqual([again.results, again.changed, again.cursor], [first.results, first.changed, first.cursor]);
    assert.equal(ledgerOf(place.root).length, length);
    await place.stop();
  }
});

test("REVIEW-07 approvals go one by one, and only equal overrides or refusals go together", LONG, async () => {
  const { room, claims } = await scene(4);
  const [a, b, c] = await Promise.all(claims.map((claim) => room.read(claim)));
  const head = ledgerOf(room.root).length;
  const alone = async (...decisions: Decision[]) => refusal(await room.decide(...decisions), "single_decision_required").decision;
  assert.equal(await alone(answerTo(a!, "sign"), answerTo(b!, "sign")), "sign");
  assert.equal(await alone(answerTo(a!, "reject"), answerTo(b!, "accept_unverified")), "accept_unverified");
  const lift = (claim: typeof a, check: string, source = "doi:10.1000/dense") => ({ decision: "override", claim: claim!.claim, version: 1, basis: claim!.basis, check, source, reason: "Known." }) as Decision;
  assert.equal(await alone(lift(a, "D-RETRACT"), lift(b, "D-ID")), "override");
  assert.equal(await alone(lift(a, "D-RETRACT"), lift(b, "D-RETRACT", "doi:10.1000/other")), "override");
  assert.equal(await alone(lift(a, "D-RETRACT"), answerTo(b!, "reject")), "override");
  // Two decisions on one claim contradict each other, whatever they are.
  (await room.decide(answerTo(a!, "reject"), answerTo(a!, "request_revision"))).refused("invalid_request");
  assert.equal(ledgerOf(room.root).length, head);
  (await room.decide(answerTo(a!, "reject"), answerTo(b!, "request_revision"), answerTo(c!, "retract"))).ok();
  assert.deepEqual(room.events("human.decided").map(({ data }) => data.decision), ["reject", "request_revision", "retract"]);
  await room.stop();
});
