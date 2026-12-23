// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { pendingChecks } from "@keraia/host";
import { type AuditServer, CHECKER, copyWhen, newReview, serve, verdictsOf } from "./support.ts";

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
