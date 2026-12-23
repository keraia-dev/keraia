// SPDX-License-Identifier: AGPL-3.0-only

// Mutation: `judge` does not ask for `replaces`. Then the later packet wins, and a rejected claim shows as `verified[H]`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { mixedDocument } from "../read/support.ts";
import { DENSE, LONG, agree, answerTo, asked, checkOf, labelOf, ledgerOf, newId, open, refusal } from "./support.ts";

const KINDS = ["sign", "reject", "accept_unverified", "request_revision", "retract"] as const;

/** Paraphrases in a session without an auditor: each may be signed, accepted and refused. */
async function scene(count: number) {
  const { desk, evidence, idOf } = mixedDocument({ auditor: false });
  const names = Array.from({ length: count }, (_, n) => `${"abcdefghij"[n % 10]}${"klmno"[Math.floor(n / 10)]}`);
  const claims = desk.write(names.map((name) => `It is better in case ${name} [[${evidence}]].`).join("\n"), { section: "limits", title: "Limits" }).lines.slice(-count).map(({ handle }) => idOf(handle!));
  return { room: await open(desk), claims, session: desk.session };
}

test("REVIEW-06 of two decisions on the same status one is recorded and the other hears of it, for all pairs and also if both chose the same", LONG, async () => {
  const pairs = KINDS.flatMap((first) => KINDS.map((second) => [first, second] as const));
  const { room, claims } = await scene(pairs.length);
  for (const [index, [first, second]] of pairs.entries()) {
    const claim = claims[index]!;
    // Both clients read the same state, and the second request is on its way before the first is answered.
    const [a, b] = [answerTo(await room.read(claim), first), answerTo(await room.read(claim), second)];
    const before = ledgerOf(room.root).length;
    const [recorded, refused] = await Promise.all([room.decide(a), room.decide(b)]);
    const { results } = recorded.ok();
    const [conflict] = refusal(refused, "decision_conflict").conflicts!;
    // What is out of the document for good cannot be decided anew, whoever replaces what.
    assert.equal(conflict!.code, first === "retract" ? "claim_not_active" : "already_decided", `${first}, then ${second}`);
    assert.deepEqual([conflict!.decision!.event, conflict!.decision!.decision], [results[0]!.event, first]);
    assert.deepEqual(ledgerOf(room.root).slice(before).filter(({ type }) => type === "human.decided").length, 1);
  }
  await agree(room);
  await room.stop();
});

test("REVIEW-06 a change names the decision it replaces, and the last one in the ledger counts although the clock ran backwards", LONG, async () => {
  const { room, claims: [claim] } = await scene(1);
  const decided = async (kind: (typeof KINDS)[number], replaces?: string) => ((await room.decide(answerTo(await room.read(claim!), kind, replaces === undefined ? {} : { replaces }))).ok()).results[0]!.event;
  const first = await decided("reject");
  const now = await room.read(claim!);
  for (const replaces of [undefined, newId(), room.events("claim.asserted")[0]!.id]) {
    const [conflict] = refusal(await room.decide(asked(now, "sign", replaces === undefined ? {} : { replaces })), "decision_conflict").conflicts!;
    assert.deepEqual([conflict!.code, conflict!.decision!.event], ["already_decided", first]);
  }
  room.seams.clock.jump(-3_600_000);
  const second = await decided("sign", first);
  // Whoever still shows the first one replaces a decision that is not in force any more.
  assert.equal(refusal(await room.decide(asked(now, "accept_unverified", { replaces: first })), "decision_conflict").conflicts![0]!.decision!.event, second);

  const [earlier, later] = room.events("human.decided");
  assert.ok(Date.parse(later!.ts) < Date.parse(earlier!.ts), "the clock did not run backwards");
  assert.equal("replaces" in later!.data ? later!.data.replaces : undefined, earlier!.hash, "the ledger names events by their hash");
  for (const place of [room, await room.crash()]) {
    const shown = await place.read(claim!);
    assert.deepEqual([labelOf(shown), shown.decision!.event], ["verified H", second]);
    await agree(place);
    await place.stop();
  }
});

test("REVIEW-06 replacing a decision where there is none is a conflict: the screen shows another state", LONG, async () => {
  const { room, claims: [claim] } = await scene(1);
  assert.equal(refusal(await room.decide(asked(await room.read(claim!), "reject", { replaces: newId() })), "decision_conflict").conflicts![0]!.code, "basis_changed");
  assert.equal(room.events("human.decided").length, 0);
  await room.stop();
});

test("REVIEW-06 an override has a slot of its own for each check, beside the decision on the claim", LONG, async () => {
  const { room, claims: [claim], session } = await scene(1);
  await room.record(checkOf(DENSE, "D-RETRACT", "offline", newId(), session), checkOf(DENSE, "D-ID", "offline", newId(), session));
  const lift = async (check: string, more = {}) => answerTo(await room.read(claim!), "override", more, (action) => action.check === check);
  (await room.decide(answerTo(await room.read(claim!), "accept_unverified"))).ok();
  // Both read the claim before either has sent.
  const [one, two] = [await lift("D-RETRACT"), await lift("D-RETRACT", { reason: "I have asked the publisher." })];
  const { results } = (await room.decide(one)).ok();
  const [conflict] = refusal(await room.decide(two), "decision_conflict").conflicts!;
  assert.deepEqual([conflict!.code, conflict!.decision!.event, conflict!.decision!.check], ["already_decided", results[0]!.event, "D-RETRACT"]);
  (await room.decide(await lift("D-ID"))).ok();
  const shown = await room.read(claim!);
  assert.deepEqual([shown.decision!.decision, shown.allowedActions.filter(({ decision }) => decision === "override").length], ["accept_unverified", 0]);
  // Another reason for the same override.
  (await room.decide(asked(shown, "override", { check: "D-RETRACT", source: DENSE, reason: "I have asked the publisher.", replaces: results[0]!.event }))).ok();
  assert.equal(room.events("human.decided").length, 4);
  await room.stop();
});
