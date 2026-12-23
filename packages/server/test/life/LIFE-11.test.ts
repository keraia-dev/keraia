// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import { LoadGauge, SAMPLE_MS } from "../../src/life/load.ts";
import { type HostPorts, YIELDING } from "../../src/ports/index.ts";
import { type TestServer, startTestServer } from "../support/server.ts";
import { ongoingWork } from "./support.ts";

const SOURCES = join(import.meta.dirname, "../../..");
const GIB = 1024 ** 3;

/** Ten seconds in which every timer is late by so much. */
function busy({ seams: { clock } }: Pick<TestServer, "seams">, lagMs: number, samples = 10): void {
  for (let count = 0; count < samples; count++) {
    clock.stall(SAMPLE_MS + lagMs);
    clock.advance(0);
  }
}

describe("LIFE-11 overload never weakens verification", () => {
  test("LIFE-11 the list of what gives way is complete and in order, and each level contains the ones before", async () => {
    assert.deepEqual([...YIELDING], ["live", "jobs", "requests"]);
    const server = await startTestServer();
    const given = () => YIELDING.filter((work) => server.life.yields(work));
    const isBusy = () => server.life.status.warnings.some(({ code }) => code === "server_busy");
    assert.deepEqual([given(), isBusy()], [[], false]);
    for (const [lagMs, expected, shown] of [[40, [], false], [100, ["live"], false], [400, ["live", "jobs"], true], [1_500, ["live", "jobs", "requests"], true]] as const) {
      busy(server, lagMs);
      assert.deepEqual([given(), isBusy()], [[...expected], shown], `${lagMs} ms`);
    }
    // Back the same way, one level for each ten calm seconds, so that the load cannot swing.
    busy(server, 0, 9);
    assert.equal(given().length, 3);
    for (const left of [2, 1, 0]) {
      busy(server, 0, 11);
      assert.equal(given().length, left);
    }
    assert.equal(isBusy(), false);
  });

  test("LIFE-11 one long pause is no overload, and memory counts as well as time", () => {
    const paused = new LoadGauge();
    paused.sample(5_000, 0);
    for (let count = 0; count < 20; count++) paused.sample(0, 0);
    assert.equal(paused.level, 0);
    const full = new LoadGauge();
    full.sample(0, 1.1 * GIB);
    assert.equal(full.level, 2);
    full.sample(0, 1.6 * GIB);
    assert.equal(full.level, 3);
    for (let count = 0; count < 40; count++) full.sample(0, 0.95 * GIB);
    // Not below nine tenths of the threshold, so level 2 is not over.
    assert.equal(full.level, 2);
  });

  test("LIFE-11 at the highest level results of checks are recorded, commands decided, events shown and the server stopped", async () => {
    const work = ongoingWork();
    const server = await startTestServer({ parts: work.parts });
    await work.begin();
    const { client, seams } = server;
    const stream = await client.stream();
    await stream.until("job");
    busy(server, 5_000);
    assert.deepEqual(YIELDING.filter((entry) => server.life.yields(entry)), [...YIELDING]);

    const { events } = await work.core.journal.record((tx) => tx.append({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: ["A1"], removed: [] } }));
    assert.equal(events.length, 1);
    (await client.call("changeGlossary", { body: { add: ["GPT-4"] } })).ok();
    for (const by of ["kernel", "human"]) assert.equal((await stream.until("ledger")).data.actor.kind, by);
    // The running audit was neither ended nor called finished.
    assert.deepEqual(work.ended, []);
    assert.equal((await client.call("getHealth")).ok().status.state, "ready");
    assert.ok(!seams.steps.passed.includes("stop.jobs"));
    await server.stop();
    assert.deepEqual(work.ended, ["audit", "model", "program"]);
  });

  test("LIFE-11 nobody who checks or talks to the generator can ask whether to leave something out", () => {
    // Modules of packages/host get this type. It compiles only as long as the question is not in it.
    const known: Record<keyof HostPorts["life"], true> = { onLeaving: true, upstream: true };
    assert.deepEqual(Object.keys(known).sort(), ["onLeaving", "upstream"]);

    const asking = globSync("{server,host,kernel}/src/**/*.ts", { cwd: SOURCES }).filter((path) => /\.yields\(|LoadGauge/.test(readFileSync(join(SOURCES, path), "utf8")));
    const allowed = /^server\/src\/(life|stream|jobs|http|read|sessions)\//;
    assert.ok(asking.length > 0);
    assert.deepEqual(asking.filter((path) => !allowed.test(path)), []);
  });
});
