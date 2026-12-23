// SPDX-License-Identifier: AGPL-3.0-only

// The label itself is a law of the kernel (D17). Here a person signs through the API, and the premise changes by every way
// there is. Mutation: `basis` leaves out the premises (ports/claims.ts); then the signature of the second test is recorded.

import assert from "node:assert/strict";
import { test } from "node:test";
import { mixedDocument } from "../read/support.ts";
import { LONG, type Room, agree, answerTo, asked, audit, labelOf, open, refusal } from "./support.ts";

type Scene = Awaited<ReturnType<typeof scene>>;
async function scene() {
  const document = mixedDocument();
  const { desk, inference, paraphrase, idOf, session, evidence } = document;
  const ids = { conclusion: idOf(inference), premise: idOf(paraphrase) };
  const room = await open(desk);
  await room.submit(session);
  return { room, session, evidence, inference, paraphrase, ...ids };
}

const WAYS: Readonly<Record<string, { change(scene: Scene): Promise<unknown>; reason: string }>> = {
  "is revised": { change: ({ room, session, paraphrase, evidence }) => room.revise(session, paraphrase, `It is good [[${evidence}]].`), reason: "premise_revised" },
  "is edited by the person": { change: async ({ room, premise, evidence }) => (await room.client.call("editClaim", { params: { claim: premise }, body: { version: 1, cm: `It is good [[${evidence}]].` } })).ok(), reason: "premise_revised" },
  "is retracted": { change: async ({ room, premise }) => (await room.decide(answerTo(await room.read(premise), "retract"))).ok(), reason: "inactive_premise" },
  "is rejected": { change: async ({ room, premise }) => (await room.decide(answerTo(await room.read(premise), "reject"))).ok(), reason: "premise_rejected" },
};

const stands = async (room: Room, claim: string, label: string) => {
  const shown = await room.read(claim);
  assert.equal(labelOf(shown), label);
  await agree(room);
  return shown;
};

for (const [way, { change, reason }] of Object.entries(WAYS)) {
  test(`REVIEW-04 a signed conclusion is rejected once its premise ${way}, waits in the queue again, and needs a new signature`, LONG, async () => {
    const all = await scene();
    const { room, conclusion } = all;
    assert.deepEqual(await room.queueOf(conclusion), ["inference"]);
    (await room.decide(answerTo(await room.read(conclusion), "sign"))).ok();
    await stands(room, conclusion, "verified H");
    assert.deepEqual(await room.queueOf(conclusion), []);

    await change(all);
    await room.settled();
    for (const now of [room, await room.crash()]) {
      const shown = await stands(now, conclusion, `rejected D ${reason}`);
      assert.deepEqual(await now.queueOf(conclusion), ["inference"], "nobody hears that the conclusion has lost its ground");
      assert.ok(!shown.allowedActions.some(({ decision }) => decision === "sign"), "a signature would change nothing");
      await now.settled();
      if (now !== room) await now.stop();
    }
    await room.stop();
  });

  test(`REVIEW-04 a signature on its way when the premise ${way} is a conflict`, LONG, async () => {
    const all = await scene();
    const { room, conclusion } = all;
    const signature = answerTo(await room.read(conclusion), "sign");
    await change(all);
    const [conflict] = refusal(await room.decide(signature), "decision_conflict").conflicts!;
    assert.deepEqual([conflict!.code, conflict!.current!.reason], ["basis_changed", reason]);
    assert.ok(!room.events("human.decided").some(({ data }) => data.decision === "sign"));
    await room.stop();
  });
}

test("REVIEW-04 a premise that the audit rejects after the signature takes the conclusion with it", LONG, async () => {
  const { room, session, premise, conclusion, paraphrase, evidence, inference } = await scene();
  await room.revise(session, paraphrase, `It is good [[${evidence}]].`);
  await room.revise(session, inference, `{i ${paraphrase}} So it is worth a try.`);
  await room.submit(session);
  // Signed while the audit of the premise is still to come.
  (await room.decide(answerTo(await room.read(conclusion), "sign"))).ok();
  await stands(room, conclusion, "pending");
  await audit(room, session, [{ claim: premise, version: 2, verdict: "fail" }]);
  await stands(room, conclusion, "rejected D premise_rejected");
  assert.deepEqual(await room.queueOf(conclusion), ["inference"]);
  assert.deepEqual(await room.queueOf(premise), ["auditor_rejected"]);
  await room.stop();
});

test("REVIEW-04 written again with the same words, by the agent or by the person, the conclusion rests on the new premise and has no signature", LONG, async () => {
  for (const who of ["agent", "person"]) {
    const { room, session, conclusion, inference, paraphrase, evidence } = await scene();
    (await room.decide(answerTo(await room.read(conclusion), "sign"))).ok();
    await room.revise(session, paraphrase, `It is good [[${evidence}]].`);
    const { cm } = await room.read(conclusion);
    if (who === "agent") assert.ok((await room.revise(session, inference, cm)).recorded);
    else assert.equal((await room.client.call("editClaim", { params: { claim: conclusion }, body: { version: 1, cm } })).ok().droppedDecision?.decision, "sign");
    const now = await room.read(conclusion);
    assert.deepEqual([now.version, now.label, now.decision], [2, "pending", null]);
    await agree(room);
    assert.equal(refusal(await room.decide(asked({ ...now, version: 1 }, "sign")), "decision_conflict").conflicts![0]!.code, "version_conflict");
    await room.stop();
  }
});
