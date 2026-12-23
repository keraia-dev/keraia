// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import { cursorOf } from "../../src/ports/index.ts";
import { ledgerOf } from "../support/project.ts";
import { startTestServer } from "../support/server.ts";
import { hasLock, isAlive, ongoingWork } from "./support.ts";

const add = { body: { add: ["GPT-4"] } };

describe("LIFE-06 work goes on although nothing can be recorded", () => {
  /** A server on which a model, a program and an audit run, and whose drive has just failed. */
  async function failed() {
    const work = ongoingWork();
    const server = await startTestServer({ parts: work.parts });
    await work.begin();
    const stream = await server.client.stream();
    await stream.until("job");
    server.seams.sync.failNext();
    const atWork = server.seams.steps.hold("stop.jobs");
    (await server.client.call("changeGlossary", add)).refused("outcome_unknown");
    await atWork.reached;
    return { ...server, work, stream, atWork };
  }
  const abortTurn = ({ client, root, work }: Awaited<ReturnType<typeof failed>>): Promise<Response> => client.send(
    "POST", `/v1/sessions/${work.session}/abort`,
    { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Keraia-Seen": cursorOf(ledgerOf(root)[0]!) }, JSON.stringify({ turn: work.session }),
  );

  test("LIFE-06 the server itself ends calls, programs and jobs, records nothing, and goes on answering", async () => {
    const server = await failed();
    const { client, life, root, seams, stream, work, atWork } = server;
    const written = ledgerOf(root).length;
    atWork.release();
    await life.degrade("write_failed");
    assert.deepEqual(work.ended, ["audit", "model", "program"]);
    assert.deepEqual([isAlive(work.pid), work.requests()], [false, 1]);
    assert.equal((await stream.until("status")).data.state, "read_only");
    assert.deepEqual(seams.log.entries.filter(({ code }) => code === "stop_hook_failed"), []);
    assert.equal(ledgerOf(root).length, written);
    const { status } = (await client.call("getHealth")).ok();
    assert.deepEqual([status.state, status.reason], ["read_only", "write_failed"]);
    // Work that would begin now has to hear the same.
    await assert.rejects(work.core.journal.record((tx) => tx.append({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: ["A1"], removed: [] } })), { code: "read_only" });
    // Other modules stay, so a stop of the server still has everything to do that needs no writing.
    assert.equal(hasLock(root), true);
    await server.stop();
    assert.deepEqual([(await stream.rest()).at(-1)?.event, hasLock(root)], ["bye", false]);
  });

  test("LIFE-06 a stop of the turn works at once, before the server has come to it, and says that it is not recorded", async () => {
    const server = await failed();
    const response = await abortTurn(server);
    const body = (await response.json()) as { changed: boolean; recorded?: boolean };
    assert.deepEqual([response.status, body.changed, body.recorded], [200, true, false]);
    server.atWork.release();
    await server.life.degrade("write_failed");
    assert.equal(server.work.requests(), 1);
  });

  for (const why of ["project_moved", "project_gone"] as const) {
    test(`LIFE-06 with ${why} there is nothing left to serve: the server ends its work and then itself`, async () => {
      const work = ongoingWork();
      const { client, life, seams, stop } = await startTestServer({ parts: work.parts });
      await work.begin();
      const stream = await client.stream();
      await stream.until("job");
      void life.degrade(why);
      const states = (await stream.rest()).flatMap(({ event, data }): [string, string | undefined][] => (event === "status" ? [[data.state, data.reason]] : event === "bye" ? [[event, data.reason]] : []));
      assert.deepEqual(states, [["read_only", why], ["stopping", undefined], ["bye", "stopping"]]);
      await stop();
      assert.deepEqual([work.ended, seams.steps.passed.at(-1)], [["audit", "model", "program"], "stop.writer"]);
    });
  }
});
