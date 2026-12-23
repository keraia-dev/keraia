// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { CreateModule } from "../../src/ports/index.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { startTestServer } from "../support/server.ts";
import { modules } from "./modules.ts";
import { PATIENT, hasLock, inScenario, recoveriesOf } from "./support.ts";

const HOUR = 3_600_000;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

describe("LIFE-04 the machine sleeps and wakes up", () => {
  test("LIFE-04 what is overdue happens once, and the server is not called busy", PATIENT, async () => {
    let looks = 0;
    const review: CreateModule = ({ life }) => { life.onWatch(() => { looks++; }); return {}; };
    const { client, life, seams } = await startTestServer({ parts: { modules: { ...modules, build: review } } });
    const stream = await client.stream();
    await stream.until("status");
    seams.clock.stall(HOUR);
    seams.clock.advance(0);
    for (let turns = 0; turns < 5; turns++) await seams.clock.turn();
    assert.equal(looks, 1);
    assert.deepEqual([life.yields("live"), life.status.warnings], [false, []]);
    await stream.until("heartbeat");
    // Only what comes after the command is new, so a second heartbeat would stand before it.
    (await client.call("changeGlossary", { body: { add: ["GPT-4"] } })).ok();
    await stream.until("ledger");
    assert.equal(stream.frames.filter(({ event }) => event === "heartbeat").length, 1);
  });

  test("LIFE-04 a stop whose work ended while the machine slept is a stop in good order", PATIENT, async () => {
    const job = Promise.withResolvers<void>();
    const build: CreateModule = ({ jobs }) => { jobs.start({ kind: "build", equal: "a", run: () => job.promise }); return {}; };
    const { root, seams, stop } = await startTestServer({ parts: { modules: { ...modules, build } } });
    const stopping = stop();
    await seams.clock.turn();
    job.resolve();
    // The timer of the deadline is the first to run after the sleep, before anybody has looked at the job.
    seams.clock.stall(HOUR);
    seams.clock.advance(0);
    await stopping;
    assert.equal(hasLock(root), false);
  });

  test("LIFE-04 a stopped process stays the owner, and its clients miss nothing", PATIENT, async () => {
    const root = newProject();
    const heartbeatMs = 100;
    const server = await inScenario(root, "quick heartbeat", String(heartbeatMs));
    const { client } = server;
    const stream = await client.stream();
    await stream.until("heartbeat");
    server.signal("SIGSTOP");
    await sleep(12 * heartbeatMs);
    server.signal("SIGCONT");
    (await client.call("changeGlossary", { body: { add: ["GPT-4"] } })).ok();
    await stream.until("ledger", ({ data }) => data.type === "glossary.updated");
    // Twelve were due. One is late, and a few may lie between the signals and the command on a busy machine.
    assert.ok(stream.frames.filter(({ event }) => event === "heartbeat").length < 8);
    assert.equal((await client.call("getHealth")).ok().pid, server.pid);
    assert.equal(recoveriesOf(ledgerOf(root)), 0);
  });
});
