// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { pendingChecks } from "@keraia/host";
import { newUlid, systemRuntime } from "@keraia/kernel/core";
import type { BlobRef, NewEvent, Ulid } from "@keraia/schema";
import { HumanContext } from "../../src/ports/index.ts";
import { type AuditServer, CHECKER, MODEL, copyWhen, newReview, serve, verdictsOf } from "./support.ts";

const isCheck = ({ data }: { data: { code: string } }) => data.code === "M-SUPPORT-CHECK";
const pending = (server: AuditServer) => server.core.journal.read((state) => pendingChecks(state, server.view(({ session }) => session)));

test("AUDIT-10 after a crash with 5 of 10 checks recorded, exactly the other five are asked about", async () => {
  const { root, claims, session } = newReview({ claims: 10, checker: CHECKER });
  const first = await serve({ root });
  let recorded = 0;
  const copies = copyWhen(first, (events) => events.some((event) => event.type === "check.recorded" && isCheck(event) && ++recorded === 5));
  assert.equal(pending(first), 10);
  await first.record({ type: "session.resumed", actor: { kind: "kernel", version: "1" }, session, data: { cause: "restart" } });
  await first.until("check.recorded", 10, isCheck);
  assert.equal(pending(first), 0);

  const second = await serve({ root: copies[0]! });
  assert.equal(pending(second), 5);
  assert.equal(second.models.asked("check").length, 0, "nobody pays for anything before the session goes on");
  // A verdict that is missing is none, and the crash is no attempt of the model.
  assert.ok(claims.every((claim) => second.label(claim) === "pending M-SUPPORT-AUDIT"));
  const done = new Set(verdictsOf(second.events("check.recorded"), "M-SUPPORT-CHECK").map((text) => text.split(" ")[0]));
  await second.record({ type: "session.resumed", actor: { kind: "kernel", version: "1" }, session, data: { cause: "restart" } });
  await second.until("check.recorded", 10, isCheck);
  assert.deepEqual(second.models.asked("check").map(({ statement }) => statement).sort(), claims.filter(({ id }) => !done.has(id)).map(({ statement }) => statement).sort());
  assert.deepEqual(verdictsOf(second.events("check.recorded"), "M-SUPPORT-CHECK").toSorted(), claims.map(({ id }) => `${id} pass`).toSorted());
});

test("AUDIT-10 a claim is checked as soon as it is written, and once", async () => {
  const { root, evidence } = newReview({ claims: 2, checker: CHECKER });
  const server = await serve({ root });
  const [line] = await server.write([`The retriever R0 improves recall by 20% on 500 questions [[${evidence[0]!}]].`]);
  assert.ok(line!.accepted);
  await server.until("check.recorded", 3, isCheck);
  await server.write([`The retriever R1 improves recall by 21% on 501 questions [[${evidence[1]!}]].`]);
  await server.until("check.recorded", 4, isCheck);
  assert.equal(server.models.asked("check").length, 4);
});

test("AUDIT-10 a claim that a check of class D rejects is not sent to the checker", async () => {
  const { root, evidence } = newReview({ claims: 1, checker: CHECKER });
  const server = await serve({ root });
  await server.write([`The retriever R0 improves recall by 77% [[${evidence[0]!}]].`]);
  await server.until("check.recorded", 1, isCheck);
  assert.equal(pending(server), 0);
  assert.ok(server.models.asked("check").every(({ statement }) => !statement.includes("77")));
});

test("AUDIT-10 what the kernel no longer rejects is asked about while the agent waits to hand in, and nobody pays for a document at rest", async () => {
  const { root, claims, session } = newReview({ claims: 2, checker: CHECKER });
  const server = await serve({ root });
  const kernel = { kind: "kernel", version: "1" } as const;
  const asked = () => server.models.asked("check").map(({ statement }) => statement);
  const { source } = server.events("source.registered")[0]!.data;
  const notice = (outcome: { verdict: "pass"; reinstated: true } | { verdict: "fail"; reason: "retracted" }) =>
    server.record({ type: "check.recorded", actor: kernel, session, data: { check: newUlid(systemRuntime), code: "D-RETRACT", algorithm: "D-RETRACT@1", target: { source }, inputs: [], flags: [], ...outcome } });
  const person = HumanContext.of({ username: "reader" });
  const override = ({ id }: { id: string }) => server.records.writer.commit((tx) => tx.append({
    type: "human.decided", actor: person.actor, session,
    data: { decision: "override", claim: id, version: 1, on: server.events("claim.asserted").find(({ data }) => data.claim === id)!.hash, check: "D-RETRACT", source, observed: { verdict: "fail", reason: "retracted" }, reason: "It is the subject." },
  }), { human: person, command: { key: randomUUID(), fingerprint: `hmac-sha256:${"0".repeat(64)}` } });
  const [first, second] = claims as [typeof claims[0], typeof claims[0]];

  await notice({ verdict: "pass", reinstated: true });
  await notice({ verdict: "fail", reason: "retracted" });
  override(first!);
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  assert.deepEqual([pending(server), asked()], [1, []], "nobody waits, so nobody pays");

  const [invocation, call] = [newUlid(systemRuntime), newUlid(systemRuntime)];
  await server.record({ type: "tool.called", actor: MODEL, session, data: { invocation, call, toolCallId: "1", tool: "submit", arguments: await server.core.blobs.store("{}", { class: "work" }) } });
  await server.until("check.recorded", 1, isCheck);
  assert.deepEqual(asked(), [first!.statement]);
  await notice({ verdict: "pass", reinstated: true });
  await server.until("check.recorded", 2, isCheck);
  assert.deepEqual(asked(), [first!.statement, second!.statement]);
});

test("AUDIT-10 a session whose checker is no longer in the configuration has a result that says so, and nobody waits for more", async () => {
  const { root, session } = newReview({ claims: 2, checker: { ...CHECKER, model: "check-0" } as typeof CHECKER });
  const server = await serve({ root });
  await server.record({ type: "session.resumed", actor: { kind: "kernel", version: "1" }, session, data: { cause: "restart" } });
  const found = await server.until("check.recorded", 2, isCheck);
  assert.deepEqual(found.map(({ data }) => [data.verdict, "reason" in data && data.reason]), [["inconclusive", "provider_error"], ["inconclusive", "provider_error"]]);
  assert.deepEqual([pending(server), server.models.asked("check").length], [0, 0]);
});

test("AUDIT-10 a call that a crash left open, and one in a branch that was left, wait for nothing", async () => {
  const handIn = (session: Ulid, args: BlobRef) => {
    const [invocation, call] = [newUlid(systemRuntime), newUlid(systemRuntime)];
    return { type: "tool.called", actor: MODEL, session, data: { invocation, call, toolCallId: "1", tool: "submit", arguments: args } } satisfies NewEvent;
  };
  const { root, claims, session } = newReview({ claims: 2, checker: CHECKER, more: (desk) => { desk.record(handIn(desk.session, desk.blobs.putJson({}, { class: "work" }))); } });
  const server = await serve({ root });
  const { source } = server.events("source.registered")[0]!.data;
  const something = () => server.record({ type: "check.recorded", actor: { kind: "kernel", version: "1" }, session, data: { check: newUlid(systemRuntime), code: "D-RETRACT", algorithm: "D-RETRACT@1", target: { source }, inputs: [], flags: [], verdict: "pass", reinstated: true } });
  const rest = () => new Promise((resolve) => { setTimeout(resolve, 200); });
  await something();
  await rest();
  assert.deepEqual([pending(server), server.models.asked("check").length], [2, 0], "the process that waited is gone");

  await server.begin({ checker: CHECKER });
  const args = await server.core.blobs.store("{}", { class: "work" });
  await server.record(handIn(session, args));
  await something();
  await rest();
  assert.deepEqual([pending(server), server.models.asked("check").length], [2, 0], "nobody has gone on in the active branch");

  await server.record(handIn(server.view(({ session: active }) => active), args));
  await server.until("check.recorded", 2, isCheck);
  assert.deepEqual(server.models.asked("check").map(({ statement }) => statement).toSorted(), claims.map(({ statement }) => statement).toSorted());
});
