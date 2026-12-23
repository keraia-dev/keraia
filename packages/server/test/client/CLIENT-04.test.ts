// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { createProjections } from "../../src/read/projections.ts";
import { READY, calls, partsOf, text } from "../sessions/support.ts";
import { ledgerOf } from "../support/project.ts";
import { startTestServer } from "../support/server.ts";
import { example, scripted } from "./scripted.ts";
import { follow, meanwhile, upTo } from "./support.ts";

const [planned, escalated] = [example("getSession", "sessionAwaitingPlan"), example("getSession", "sessionAwaitingEscalation")];
const SESSION: string = planned["session"];
const paused = (pausedFor: string) => ({ event: "session", data: { session: SESSION, state: "paused", pausedFor, steps: { used: 1, limit: 200 }, unreadInputs: 0, pendingChecks: 0 } });

test("CLIENT-04 a question that history has answered is never asked, and the open one only when everything up to the present is there", async () => {
  const server = await scripted();
  const answered = "01MAH2650RHYAEFVFFM3X54ZE9";
  server.record("escalation.raised", { escalation: answered, message: "q" }, { session: SESSION });
  server.record("session.paused", { reason: "escalation" }, { session: SESSION });
  server.record("escalation.answered", { escalation: answered }, { session: SESSION });
  server.record("escalation.raised", { escalation: escalated["awaiting"].escalation.escalation, message: "q" }, { session: SESSION });
  server.bodies.set(`/v1/sessions/${SESSION}`, () => escalated);
  server.present = [paused("escalation")];
  let finish = () => {};
  server.onStream = (stream) => {
    server.hello(stream);
    server.history(stream);
    finish = () => server.caughtUp(stream);
  };
  const seen = follow(server.root, { after: "start" });
  await seen.until("the whole history", () => seen.events.length === server.ledger.length);
  await meanwhile(seen.clock, 50, 20);
  assert.deepEqual([seen.asked, server.count(`/v1/sessions/${SESSION}`)], [[], 0]);
  assert.ok(seen.events.every(({ isNow }) => !isNow));

  finish();
  await seen.until("the open question", () => seen.asked.length > 0);
  await meanwhile(seen.clock, 50, 20);
  assert.deepEqual(seen.asked.map((question) => question.kind === "escalation" && question.escalation.escalation), [escalated["awaiting"].escalation.escalation]);
});

test("CLIENT-04 a question is asked once, also over a new connection, and taken back when somebody else has answered", async () => {
  const server = await scripted();
  let session = planned;
  server.bodies.set(`/v1/sessions/${SESSION}`, () => session);
  server.present = [paused("plan_confirmation")];
  const seen = follow(server.root);
  await seen.until("the question", () => seen.asked.length === 1);
  server.streams[0]!.end();
  await seen.until("another connection", () => server.streams.length === 2 && seen.client.phase === "live", 20);
  await meanwhile(seen.clock, 50, 20);
  assert.deepEqual([seen.asked.length, seen.closed.length, seen.client.questions.size], [1, 0, 1]);

  // In another window.
  session = { ...planned, state: "running", awaiting: null };
  server.present = [];
  server.record("plan.confirmed", { plan: planned["awaiting"].plan }, { session: SESSION });
  server.streams[1]!.send("session", { ...paused("").data, state: "running", pausedFor: undefined });
  await seen.until("the end of the question", () => seen.closed.length === 1);
  assert.deepEqual([seen.closed[0], seen.client.questions.size], [seen.asked[0], 0]);
});

test("CLIENT-04 an answer about a session that was overtaken by the next question does not bring the old one back", async () => {
  const server = await scripted();
  let session = planned;
  const path = `/v1/sessions/${SESSION}`;
  server.bodies.set(path, () => session);
  const seen = follow(server.root);
  await seen.live();
  const held = server.hold(path);
  server.streams[0]!.send("session", paused("plan_confirmation").data);
  await seen.until("the first look", () => held.waiting.length === 1);
  held.stop();
  session = escalated;
  server.record("plan.confirmed", { plan: planned["awaiting"].plan }, { session: SESSION });
  server.record("escalation.raised", { escalation: "e", message: "q" }, { session: SESSION });
  server.streams[0]!.send("session", paused("escalation").data);
  await seen.until("both events", () => seen.events.length === 2);
  held.waiting[0]!();
  await seen.until("the present question", () => seen.asked.length > 0);
  await meanwhile(seen.clock, 50, 20);
  assert.deepEqual(seen.asked.map(({ kind }) => kind), ["escalation"]);
});

test("CLIENT-04 a question that is found while history arrives waits until everything is there", async () => {
  const server = await scripted();
  const path = `/v1/sessions/${SESSION}`;
  server.bodies.set(path, () => planned);
  const seen = follow(server.root);
  await seen.live();
  const held = server.hold(path);
  const [stream] = server.streams;
  stream!.send("session", paused("plan_confirmation").data);
  await seen.until("the look", () => held.waiting.length === 1);
  server.behind(stream!);
  await seen.until("behind", () => seen.client.phase === "behind");
  held.stop();
  held.waiting[0]!();
  await meanwhile(seen.clock, 50, 20);
  assert.deepEqual(seen.asked, []);
  server.present = [paused("plan_confirmation")];
  server.caughtUp(stream!);
  await seen.until("the question", () => seen.asked.length === 1);
});

test("CLIENT-04 the server: a client that begins at the start asks nothing for the past, and an answer to an answered question is refused", async () => {
  const { parts } = partsOf({ script: [...READY, calls(["escalate", { kind: "decision", message: "Which one?", options: ["This", "That"] }]), text("Thanks.")] });
  const server = await startTestServer({ parts: { ...parts, modules: { ...parts.modules!, read: createProjections } } });
  const first = follow(server.root);
  const { client } = first;
  await first.live();
  const made = await client.send("createSession", { body: { document: "review", autoConfirmPlan: true } });
  assert.ok(made.state === "done");
  const { session } = made.answer!.session;
  assert.equal((await client.send("sendInput", { params: { session }, body: { text: "Write.", mode: "queue" } })).state, "done");
  await first.until("the plan", () => first.events.some(({ event }) => event.type === "plan.confirmed"));
  await first.until("the end of the first turn", () => client.sessions.get(session)?.state === "idle");
  assert.equal((await client.send("sendInput", { params: { session }, body: { text: "Go on.", mode: "queue" } })).state, "done");
  await first.until("the question", () => first.asked.length === 1);
  const [question] = first.asked;
  assert.ok(question?.kind === "escalation");
  const { escalation } = question.escalation;
  assert.equal((await client.send("answerEscalation", { params: { escalation }, body: { text: "This.", option: 0 } })).state, "done");
  await first.until("the end of the question", () => first.closed.length === 1);
  await first.until("the end of the turn", () => client.sessions.get(session)?.state === "idle");

  const second = follow(server.root, { after: "start" });
  await second.live();
  const { length } = ledgerOf(server.root);
  assert.deepEqual(second.events.map(({ event }) => event.seq), upTo(length - 1));
  assert.ok(second.events.some(({ event }) => event.type === "escalation.raised"));
  await meanwhile(second.clock, 100, 10);
  assert.deepEqual(second.asked, []);
  const late = await second.client.send("answerEscalation", { params: { escalation }, body: { text: "That.", option: 1 } });
  assert.ok(late.state === "not_recorded" && late.error?.code === "already_answered");
  assert.equal(ledgerOf(server.root).length, length);
});
