// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { mixedDocument } from "../read/support.ts";
import { LONG, answerTo, ledgerOf, open, refusal } from "./support.ts";

test("REVIEW-02 of two edits of one version the first makes the next version and the second is a conflict, while another claim is edited undisturbed", LONG, async () => {
  for (const first of [0, 1]) {
    const { desk, digits, open: other, evidence, idOf } = mixedDocument();
    const [claim, elsewhere] = [idOf(digits), idOf(other)];
    const room = await open(desk);
    const edit = (id: string, version: number | undefined, cm: string) => room.client.call("editClaim", { params: { claim: id }, body: { version, cm } as { version: number; cm: string } });
    (await edit(claim, 1, "We looked at 21 systems.")).ok();
    (await edit(claim, 2, "We looked at 22 systems.")).ok();

    const held = room.seams.steps.hold("decision.before_commit");
    const texts = ["We looked at 23 systems.", "We looked at 24 systems."];
    const early = edit(claim, 3, texts[first]!);
    await held.reached;
    // The one that came later is through first, and so is an edit of another claim: a version is compared, not the head.
    const { claim: fourth, droppedDecision } = (await edit(claim, 3, texts[1 - first]!)).ok();
    assert.deepEqual([fourth.version, droppedDecision], [4, null]);
    assert.equal((await edit(elsewhere, 1, `It also wins elsewhere [[${evidence}]].`)).ok().claim.version, 2);
    held.release();
    const { current } = refusal(await early, "version_conflict");
    assert.deepEqual([current!.claim, current!.version], [claim, 4]);
    (await edit(claim, undefined, "We looked at 25 systems.")).refused("invalid_request");

    assert.deepEqual(room.events("claim.revised").filter(({ data }) => data.claim === claim).map(({ data }) => [data.version, data.cm]), [[2, "We looked at 21 systems."], [3, "We looked at 22 systems."], [4, texts[1 - first]]]);
    await room.stop();
  }
});

test("REVIEW-02 the answer to an edit is what is shown afterwards, names the decision that is gone, and records nothing for the same text", LONG, async () => {
  const { desk, digits, paraphrase, evidence, idOf } = mixedDocument();
  const room = await open(desk);
  const claim = idOf(digits);
  const signed = (await room.decide(answerTo(await room.read(claim), "sign", { comment: "Counted them." }))).ok();
  const { cm } = await room.read(claim);
  const head = ledgerOf(room.root).length;
  const same = (await room.client.call("editClaim", { params: { claim }, body: { version: 1, cm: ` ${cm} ` } })).ok();
  assert.deepEqual([same.changed, same.claim.version, ledgerOf(room.root).length], [false, 1, head]);

  for (const [id, text, dropped] of [[claim, "We looked at 13 systems.", signed.results[0]!.event], [idOf(paraphrase), `It is good [[${evidence}]].`, undefined]] as const) {
    const answer = (await room.client.call("editClaim", { params: { claim: id }, body: { version: 1, cm: text } })).ok();
    assert.equal(answer.changed, true);
    assert.equal(answer.droppedDecision?.event, dropped);
    if (dropped) assert.deepEqual([answer.droppedDecision!.decision, answer.droppedDecision!.comment], ["sign", "Counted them."]);
    const shown = await room.read(id) as unknown as Record<string, unknown>;
    for (const [name, value] of Object.entries(answer.claim)) assert.deepEqual(value, shown[name], name);
    assert.equal(shown["cm"], text);
    assert.deepEqual((shown["author"] as { kind: string }).kind, "human");
  }
  await room.stop();
});

test("REVIEW-02 an edit that a check refuses records nothing and says which check, and neither does one of a claim that is gone or was never there", LONG, async () => {
  const { desk, digits, paraphrase, evidence, idOf } = mixedDocument();
  const room = await open(desk);
  const [claim, removed] = [idOf(paraphrase), idOf(digits)];
  (await room.decide(answerTo(await room.read(removed), "retract"))).ok();
  const head = ledgerOf(room.root).length;
  const edit = (id: string, cm: string) => room.client.call("editClaim", { params: { claim: id }, body: { version: 1, cm } });
  const reasonsOf = async (cm: string) => refusal(await edit(claim, cm), "claim_checks_failed").problems!.map(({ code, reason }) => `${code} ${reason}`);
  // The kernel would record the first as a rejected claim, as it does for the agent. The others are no claims at all.
  assert.deepEqual(await reasonsOf(`It wins by 77% [[${evidence}]].`), ["D-NUM number_missing"]);
  assert.deepEqual(await reasonsOf("It wins [[e:zzzzz]]."), ["D-HANDLE unknown_handle"]);
  assert.deepEqual((await reasonsOf(`It wins [[${evidence}]].\nIt loses.`)).length, 1);
  assert.equal(refusal(await edit(removed, "We looked at 13 systems."), "claim_not_active").current!.state, "retracted");
  (await edit("01KDZZZZZZ0000000000000001", "Nothing.")).refused("not_found");
  assert.equal(ledgerOf(room.root).length, head);
  await room.stop();
});
