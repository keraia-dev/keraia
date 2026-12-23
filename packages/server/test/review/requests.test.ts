// SPDX-License-Identifier: AGPL-3.0-only

// What the agent hears of a request for another version, and when (README 6.4, RUN-25). What it does with the message is
// tested with the loop (test/sessions/RUN-25.test.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { NewEvent, Ulid } from "@keraia/schema";
import { mixedDocument } from "../read/support.ts";
import { LONG, answerTo, chat, ledgerOf, newId, open } from "./support.ts";

const COMMENT = "The auditor says that the passage is about another system.";
type Pause = Extract<NewEvent, { type: "session.paused" }>["data"]["reason"];

async function scene(before: (session: Ulid) => NewEvent[] = () => []) {
  const { desk, quote, digits, paraphrase, idOf, session } = mixedDocument();
  desk.record(...before(session));
  return { room: await open(desk), handles: [quote, digits, paraphrase], claims: [quote, digits, paraphrase].map(idOf), session };
}
const paused = (reason: Pause) => (session: Ulid): NewEvent[] => [{ type: "session.paused", actor: KERNEL_ACTOR, session, data: { reason } }];

for (const [state, before, delivery, more] of [
  ["is idle", undefined, "now", []],
  ["was stopped", paused("user"), "now", ["session.resumed"]],
  ["was cut off by a restart", paused("restart"), "now", ["session.resumed"]],
  ["has a question open", paused("query_confirmation"), "after_question", []],
  ["has a plan open", paused("plan_confirmation"), "after_question", []],
] as const) {
  test(`REVIEW requests: a session that ${state} gets one message with the handles of all claims, and never the comment`, LONG, async () => {
    const { room, claims, handles, session } = await scene(before);
    const head = ledgerOf(room.root).length;
    const decisions = await Promise.all(claims.map(async (claim) => answerTo(await room.read(claim), "request_revision", { comment: COMMENT })));
    const answer = (await room.client.call("recordDecisions", { body: { decisions } })).ok();
    assert.equal(answer.delivery, delivery);
    const events = ledgerOf(room.root).slice(head);
    assert.deepEqual(events.map(({ type }) => type), ["human.decided", "human.decided", "human.decided", "input.received", ...more]);
    const message = events[3]!;
    assert.ok(message.type === "input.received");
    assert.deepEqual([message.session, message.actor.kind, message.data.origin, message.data.mode], [session, "kernel", "revision_request", "queue"]);
    assert.equal(chat(room, message.data.text), handles.map((handle) => `revise ${handle} (requested by human)`).join("\n"));
    assert.equal((await room.read(claims[0]!)).decision!.comment, COMMENT);
    await room.stop();
  });
}

test("REVIEW requests: without a live session the decision stands and says that the next session hears of it", LONG, async () => {
  const { room, claims } = await scene((session) => [{ type: "session.ended", actor: KERNEL_ACTOR, session, data: { reason: "completed" } }]);
  const answer = (await room.client.call("recordDecisions", { body: { decisions: [answerTo(await room.read(claims[1]!), "request_revision")] } })).ok();
  assert.equal(answer.delivery, "next_session");
  assert.equal(room.events("input.received").length, 0);
  // Other decisions say nothing about a delivery.
  const other = (await room.client.call("recordDecisions", { body: { decisions: [answerTo(await room.read(claims[0]!), "reject")] } })).ok();
  assert.equal(other.delivery, undefined);
  await room.stop();
});

test("REVIEW requests: an item that is not about this version, and a claim that nobody has, are refused", LONG, async () => {
  const { room, claims, session } = await scene();
  await room.submit(session);
  const item = (await room.queue()).find(({ claim }) => claim?.claim === claims[1])!.item;
  const [about, other] = [await room.read(claims[1]!), await room.read(claims[0]!)];
  for (const decision of [answerTo(other, "reject", { item }), answerTo(about, "reject", { item: newId() })]) (await room.decide(decision)).refused("invalid_request");
  (await room.decide({ ...answerTo(about, "reject"), claim: newId() } as never)).refused("not_found");
  assert.equal(room.events("human.decided").length, 0);
  (await room.decide(answerTo(about, "reject", { item }))).ok();
  await room.stop();
});
