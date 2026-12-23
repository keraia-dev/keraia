// SPDX-License-Identifier: AGPL-3.0-only

// Mutation: `judge` does not compare the basis. Then the acceptance and the override below are recorded for a result that
// the person has not seen.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ANCHOR, DENSE, Desk, LONG, TEXT, answerTo, asked, audit, checkOf, labelOf, ledgerOf, newId, open, refusal } from "./support.ts";

/** A quotation and a paraphrase of a work nobody could ask the registry about. */
async function scene() {
  const desk = new Desk({ auditor: true });
  const [evidence] = desk.paper({ text: TEXT, section: "results", checks: { "D-RETRACT": "offline" } });
  const quote = desk.line(`{q} [[${evidence} "${ANCHOR}"]]`).handle!;
  const paraphrase = desk.line(`It is better [[${evidence}]].`).handle!;
  const [q, p] = [quote, paraphrase].map((handle) => desk.view.claim(handle)!.id) as [string, string];
  const { session } = desk;
  const room = await open(desk);
  return { room, session, quote: q, paraphrase: p };
}

test("REVIEW-03 an approval of a status that has changed since is a conflict that shows the new one, and a refusal still counts", LONG, async () => {
  const { room, session, quote } = await scene();
  const seen = await room.read(quote);
  assert.equal(labelOf(seen), "unverified offline");
  const approvals = [answerTo(seen, "override"), answerTo(seen, "accept_unverified")];
  // The registry answers just now. The version of the claim is the same.
  await room.record(checkOf(DENSE, "D-RETRACT", "retracted", newId(), session));
  await room.settled();
  const head = ledgerOf(room.root).length;
  for (const approval of approvals) {
    const [conflict] = refusal(await room.decide(approval), "decision_conflict").conflicts!;
    assert.deepEqual([conflict!.code, conflict!.current!.label, conflict!.current!.reason], ["basis_changed", "rejected", "retracted"]);
    assert.notEqual(conflict!.current!.basis, seen.basis);
  }
  assert.equal(ledgerOf(room.root).length, head, "an approval was recorded for a result nobody has seen");
  (await room.decide(asked(seen, "reject"))).ok();
  assert.equal(labelOf(await room.read(quote)), "rejected H");
  await room.stop();
});

test("REVIEW-03 a verdict that lands just before the signature is not outranked, but a person who has seen it may overrule it by its name and with a reason", LONG, async () => {
  const { room, session, paraphrase } = await scene();
  await room.record(checkOf(DENSE, "D-RETRACT", "pass", newId(), session));
  const seen = await room.read(paraphrase);
  const held = room.seams.steps.hold("decision.before_commit");
  const signed = room.decide(answerTo(seen, "sign"));
  await held.reached;
  const [check] = await audit(room, session, [{ claim: paraphrase, version: 1, verdict: "fail" }]);
  held.release();
  assert.equal(refusal(await signed, "decision_conflict").conflicts![0]!.code, "basis_changed");

  // With the present basis, but without a word about the verdict, or with a wrong one.
  const now = await room.read(paraphrase);
  assert.equal(labelOf(now), "rejected M not_supported");
  const head = ledgerOf(room.root).length;
  for (const wrong of [{}, { against: newId(), reason: "I know better." }]) assert.equal(refusal(await room.decide(asked(now, "sign", wrong)), "decision_conflict").conflicts![0]!.code, "against_mismatch");
  (await room.decide(asked(now, "sign", { against: check }))).refused("invalid_request");
  (await room.decide(asked(now, "sign", { reason: "I know better." }))).refused("invalid_request");
  assert.equal(ledgerOf(room.root).length, head);

  (await room.decide(answerTo(now, "sign", { reason: "The table says so." }))).ok();
  const { data } = room.events("human.decided").at(-1)!;
  assert.ok(data.decision === "sign" && "against" in data);
  assert.deepEqual([data.against, data.reason], [check, "The table says so."]);
  assert.equal(labelOf(await room.read(paraphrase)), "verified H");
  await room.stop();
});
