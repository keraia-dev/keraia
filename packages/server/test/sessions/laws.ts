// SPDX-License-Identifier: AGPL-3.0-only

// The laws of RUN in docs/server/edge-cases.md 6.9, read from a ledger without the code that they are about. Law 5 is
// about verdicts and has its tests in AUDIT.

import assert from "node:assert/strict";
import type { LedgerEvent, Ulid } from "@keraia/schema";

const TOOL_ENDS = new Set(["tool.completed", "tool.failed", "tool.denied"]);

interface Session { paused: boolean; epoch: number; request?: string | undefined; ended: boolean; calls: Map<Ulid, { allowed: boolean; epoch: number; open: number }>; asking?: Ulid | undefined }

export function assertLaws(events: readonly LedgerEvent[]): void {
  const requests = new Map<string, number>();
  const tools = new Map<Ulid, { call: Ulid; session: Ulid; ends: number }>();
  const sessions = new Map<Ulid, Session>();
  const [delivered, listed] = [new Map<string, Ulid>(), new Map<Ulid, readonly string[]>()];
  const inputs = new Set<string>();
  const at = (event: LedgerEvent) => `event ${event.seq}, ${event.type}`;

  for (const event of events) {
    const { type, data, session: id, actor, command } = event;
    // 6. Whoever is named as the author of an act has asked for it.
    if (actor.kind === "human") assert.ok(command?.fingerprint, `${at(event)}: a person did this without a request`);
    if (id !== undefined && !sessions.has(id)) sessions.set(id, { paused: false, epoch: 0, ended: false, calls: new Map() });
    const session = id === undefined ? undefined : sessions.get(id)!;

    if (type === "model.requested") {
      const key = `${data.call}/${data.attempt}`;
      assert.ok(!requests.has(key), `${at(event)}: the attempt was made before`);
      requests.set(key, 0);
      if (data.role !== "generator" || !session) continue;
      // 3, and RUN-19: one request at a time.
      assert.ok(!session.paused && !session.ended, `${at(event)}: the session does not run`);
      assert.equal(session.request, undefined, `${at(event)}: another request is open`);
      assert.equal(data.epoch, session.epoch, `${at(event)}: another epoch`);
      assert.ok([...session.calls.values()].every(({ open }) => open === 0), `${at(event)}: a call is open`);
      session.request = key;
      for (const input of data.inputs ?? []) assert.ok(inputs.has(input) && !delivered.has(input), `${at(event)}: an input that is not there or was delivered before`);
      listed.set(data.call, data.inputs ?? []);
    } else if (type === "model.responded") {
      const key = `${data.call}/${data.attempt}`;
      assert.equal(requests.get(key), 0, `${at(event)}: not the only end of a request`);
      requests.set(key, 1);
      if (!session) continue;
      if (session.request === key) session.request = undefined;
      // 2.
      if (data.outcome === "ok") {
        for (const input of listed.get(data.call) ?? []) delivered.set(input, data.call);
        session.calls.set(data.call, { allowed: data.stop === "tool_use", epoch: session.epoch, open: 0 });
      }
    } else if (type === "input.received") inputs.add(event.hash);
    else if (type === "tool.called") {
      assert.ok(!tools.has(data.invocation), `${at(event)}: this call exists`);
      tools.set(data.invocation, { call: data.call, session: id!, ends: 0 });
      const call = session!.calls.get(data.call);
      assert.ok(call, `${at(event)}: no answer asked for it`);
      call.open += 1;
    } else if (TOOL_ENDS.has(type)) {
      const { invocation } = data as { invocation: Ulid };
      const tool = tools.get(invocation);
      assert.ok(tool && tool.ends === 0, `${at(event)}: not the only end of a call`);
      tool.ends = 1;
      const call = session!.calls.get(tool.call)!;
      call.open -= 1;
      if (type !== "tool.completed") continue;
      // 3 and 4.
      assert.ok(!session!.paused && !session!.ended, `${at(event)}: the session does not run`);
      assert.ok(call.allowed && call.epoch === session!.epoch, `${at(event)}: not a call of a complete answer of this epoch`);
    } else if (type === "plan.confirmed" && data.auto) {
      // RUN-29: the person chose this when the session began, for its first plan.
      const first = events.find((other) => other.type === "plan.recorded" && other.session === id);
      const start = events.find((other) => other.type === "session.started" && other.session === id);
      assert.ok(start?.type === "session.started" && start.data.autoConfirmPlan === true, `${at(event)}: nobody chose this`);
      assert.ok(first?.type === "plan.recorded" && first.data.plan === data.plan, `${at(event)}: not the first plan of the session`);
    } else if (type === "session.paused") session!.paused = true;
    else if (type === "session.resumed") session!.paused = false;
    else if (type === "session.ended") {
      assert.ok(session!.request === undefined && [...session!.calls.values()].every(({ open }) => open === 0), `${at(event)}: something is open`);
      session!.ended = true;
    } else if (type === "context.epoch_started") {
      assert.ok(session!.request === undefined && [...session!.calls.values()].every(({ open }) => open === 0), `${at(event)}: something is open`);
      session!.epoch = data.epoch;
    }
  }
  // 1.
  for (const [key, ends] of requests) assert.equal(ends, 1, `the request ${key} has no end`);
  for (const [invocation, { ends }] of tools) assert.equal(ends, 1, `the call ${invocation} has no end`);
}
