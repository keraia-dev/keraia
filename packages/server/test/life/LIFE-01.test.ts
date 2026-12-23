// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { describe, test } from "node:test";
import { startServer } from "../../src/app.ts";
import { RESTART_SIGNAL, STAGES, cursorOf } from "../../src/ports/index.ts";
import { startProcess } from "../support/process.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";
import { RawClient } from "../support/raw.ts";
import { PATIENT, hasLock, inodeOf, isAlive, ongoingWork, recoveriesOf } from "./support.ts";

describe("LIFE-01 planned stop with streams and jobs open", () => {
  test("LIFE-01 work ends first, the accepted command is answered, and `bye` follows the last event", PATIENT, async () => {
    const work = ongoingWork();
    const { client, life, root, seams } = await startTestServer({ parts: work.parts });
    await work.begin();
    const streams = [await client.stream(), await client.stream()];
    for (const stream of streams) await stream.until("job");
    const accepting = seams.steps.hold("command.validated");
    const accepted = client.call("changeGlossary", { body: { add: ["GPT-4"] } });
    await accepting.reached;
    const [atJobs, atCommands] = [seams.steps.hold("stop.jobs"), seams.steps.hold("stop.commands")];

    const stopping = life.stop("stopping");
    await atJobs.reached;
    assert.equal((await client.call("changeGlossary", { body: { add: ["H2O"] } })).refused("stopping").applied, "not_by_this_attempt");
    atJobs.release();
    await atCommands.reached;
    assert.deepEqual(work.ended, ["audit", "model", "program"]);
    assert.equal(isAlive(work.pid), false);
    atCommands.release();
    // The command is still on its way, and its event has to be sent before the streams end.
    for (let turns = 0; turns < 5; turns++) await seams.clock.turn();
    assert.equal(seams.steps.passed.includes("stop.streams"), false);
    accepting.release();

    assert.deepEqual([...(await accepted).ok().glossary], ["GPT-4"]);
    const head = ledgerOf(root).at(-1)!;
    for (const stream of streams) {
      const frames = await stream.rest();
      // A job is no event, so its end may come at any place before `bye`.
      assert.deepEqual(frames.filter(({ event }) => event !== "job").map((frame) => (frame.event === "ledger" ? frame.data.type : frame.event)), ["status", "model.responded", "session.paused", "glossary.updated", "bye"]);
      assert.deepEqual([frames.at(-1)!.data, stream.ledger.at(-1)!.id], [{ reason: "stopping" }, cursorOf(head)]);
    }
    // The clock of the server has stood still, so nothing of this waited for a client or a deadline.
    await stopping;
    assert.equal(hasLock(root), false);
    const next = await startTestServer({ root });
    assert.equal(recoveriesOf(ledgerOf(root)), 0);
    assert.deepEqual([...(await next.client.call("changeGlossary", { body: { add: ["GPT-4"] } })).ok().glossary], ["GPT-4"]);
  });

  for (const stage of STAGES) {
    test(`LIFE-01 a second server cannot come in at ${stage}, and answers on its own socket afterwards`, PATIENT, async () => {
      const { life, root, seams } = await startTestServer();
      const hold = seams.steps.hold(`stop.${stage}`);
      const stopping = life.stop("stopping");
      await hold.reached;
      await assert.rejects(startServer({ folder: root, version: "0", seams: testSeams() }), { code: "locked" });
      hold.release();
      await stopping;
      const next = await startTestServer({ root });
      const inode = inodeOf(next.socket);
      (await next.client.call("getHealth")).ok();
      assert.equal(inodeOf(next.socket), inode);
    });
  }

  for (const [signal, reason] of [["SIGTERM", "stopping"], ["SIGINT", "stopping"], ["SIGHUP", "stopping"], [RESTART_SIGNAL, "restarting"]] as const) {
    test(`LIFE-01 the shipped server ends with ${reason} and code 0 after ${signal}`, PATIENT, async () => {
      const root = newProject();
      const server = await startProcess(root);
      const stream = await server.client.stream();
      await stream.until("status");
      server.signal(signal);
      assert.deepEqual((await stream.rest()).map(({ event, data }) => [event, "state" in data ? data.state : data]), [["status", "stopping"], ["bye", { reason }]]);
      assert.deepEqual(await server.exited, { code: 0, signal: null });
      assert.deepEqual([hasLock(root), existsSync(`${root}/.keraia/run/server.json`)], [false, false]);
      const next = await startProcess(root);
      assert.equal(next.line?.ok, true);
      assert.equal(recoveriesOf(ledgerOf(root)), 0);
    });
  }

  test("LIFE-01 whenever the signal comes, a command is recorded and answered, or neither", PATIENT, async () => {
    const answers = { ok: 0, stopping: 0, none: 0 };
    // The signal comes after so many answers, so it falls among the commands on a slow machine as well.
    for (const after of [0, 1, 5, 20, 40]) {
      const root = newProject();
      const server = await startProcess(root);
      const { client } = server;
      const terms = Array.from({ length: 60 }, (_, index) => `T${index}`);
      const seen = cursorOf(ledgerOf(root).at(-1)!);
      let [answered, isDue] = [0, () => {}];
      const due = new Promise<void>((resolve) => { isDue = resolve; });
      if (after === 0) isDue();
      const sending = terms.map(async (term) => {
        // Spread over the time around the signal.
        await new Promise((resolve) => { setTimeout(resolve, Number(term.slice(1)) / 5); });
        const outcome = await client.call("changeGlossary", { body: { add: [term] }, seen }).then((answer) => (answer.status === 200 ? "ok" : answer.refused("stopping") && "stopping"), () => "none" as const);
        if (++answered === after) isDue();
        return outcome;
      });
      await due;
      server.signal("SIGTERM");
      const outcomes = await Promise.all(sending);
      assert.deepEqual(await server.exited, { code: 0, signal: null });
      const recorded = ledgerOf(root).flatMap((event) => (event.type === "glossary.updated" ? event.data.added : []));
      assert.deepEqual(recorded.toSorted(), terms.filter((_, index) => outcomes[index] === "ok").toSorted());
      for (const outcome of outcomes) answers[outcome]++;
    }
    assert.ok(answers.ok > 0 && answers.ok < 300, JSON.stringify(answers));
  });

  test("LIFE-01 connections that say nothing, or half of something, do not hold up the stop", PATIENT, async () => {
    const root = newProject();
    const server = await startProcess(root);
    const { socket } = server.client;
    const [silent, half] = [await RawClient.open(socket), await RawClient.open(socket)];
    half.send("GET /v1/health HTTP/1.1\r\nHost: loc");
    (await server.client.call("getHealth")).ok();
    server.signal("SIGTERM");
    assert.deepEqual(await server.exited, { code: 0, signal: null });
    for (const client of [silent, half]) client.destroy();
  });
});
