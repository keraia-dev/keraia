// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { PATIENT, canonical, lockFile } from "../start/support.ts";
import { startProcess } from "../support/process.ts";
import { newProject } from "../support/project.ts";
import { CLAIM, claimWith, pathOf, scripted } from "./scripted.ts";
import { follow, meanwhile, seqs, sleep, upTo } from "./support.ts";

/** What the launcher says of a server that holds the lock and does not answer. */
const UNRESPONSIVE = { ok: false, error: { code: "server_unresponsive", message: "The server of this project runs, but it does not answer." } } as const;

describe("CLIENT-07", () => {
  test("CLIENT-07 a stream without a byte for three heartbeats is dead; until then a blocked server is waited for", async () => {
    const server = await scripted();
    server.bodies.set(pathOf(CLAIM), () => claimWith("verified"));
    const { client, clock, until, live } = follow(server.root);
    const claim = client.view("getClaim", { claim: CLAIM });
    await live();
    await until("the claim", () => !claim.isOutdated);
    const [stream] = server.streams;
    stream!.send("heartbeat", { head: server.head, at: "" });
    await sleep(20);
    // The last one came 15 s before the loop was blocked for 20 s.
    clock.advance(35_000);
    await sleep(20);
    assert.equal(client.phase, "live");
    stream!.send("heartbeat", { head: server.head, at: "" });
    await sleep(20);
    clock.advance(44_000);
    await sleep(20);
    assert.deepEqual([client.phase, server.streams.length], ["live", 1]);
    clock.advance(1_000);
    await until("the end of the patience", () => client.interruption !== undefined);
    assert.equal(client.interruption!.why, "silent");
    assert.ok(claim.isOutdated, "nothing on the screen is certain now");
    assert.equal(client.label(CLAIM)!.isOutdated, true);
    await live();
    assert.equal(server.streams.length, 2);
  });

  test("CLIENT-07 a connection that is accepted and does not say `hello` within 10 s has failed, whatever else arrives", async () => {
    const server = await scripted();
    server.onStream = (stream) => { if (server.streams.length > 1) server.catchUp(stream); };
    const { client, clock, until, live } = follow(server.root);
    await until("the stream", () => server.streams.length === 1);
    for (let second = 0; second < 9; second++) {
      server.streams[0]!.raw(": still here\n\n");
      await sleep(5);
      clock.advance(1_000);
    }
    await sleep(5);
    assert.equal(client.interruption, undefined);
    clock.advance(1_000);
    await until("the end of the patience", () => client.interruption?.why === "silent");
    await live();
  });

  test("CLIENT-07 a stopped server process: it is not responding, nobody starts another one, and nothing is missing when it goes on", PATIENT, async () => {
    const root = canonical(newProject());
    const server = await startProcess(root);
    let isStopped = false;
    const seen = follow(root, { launch: async () => (isStopped ? UNRESPONSIVE : { ok: true, instance: "" }) });
    const { client, clock } = seen;
    await seen.live();
    const first = Number(client.cursor!.split(".")[0]) + 1;
    const add = async (term: string) => (await server.client.call("changeGlossary", { body: { add: [term] } })).ok();
    await add("before");
    await seen.until("the event", () => seen.events.length === 1);
    const lock = readFileSync(lockFile(root), "utf8");

    server.signal("SIGSTOP");
    isStopped = true;
    await sleep(20);
    clock.advance(40_000);
    await sleep(20);
    assert.equal(client.phase, "live");
    clock.advance(5_000);
    await seen.until("the end of the patience", () => client.interruption?.why === "silent");
    // The system accepts for a stopped process, so each new attempt ends only with its own limit.
    await seen.until("the launcher", () => client.problem?.code === "server_unresponsive", 1_000);
    await meanwhile(clock, 100, 1_000);
    assert.notEqual(client.phase, "live");
    assert.notEqual(client.phase, "failed", "it may go on at any moment");

    server.signal("SIGCONT");
    isStopped = false;
    await add("after");
    await seen.until("the second event", () => seen.events.length === 2, 10);
    await seen.live();
    assert.deepEqual(seqs(seen), upTo(first + 1, first));
    assert.equal(client.problem, undefined);
    assert.equal(readFileSync(lockFile(root), "utf8"), lock, "the same process");
  });

  test("CLIENT-07 a machine that slept: what has arrived meanwhile is read before anybody looks at the time", async () => {
    const server = await scripted();
    const { client, clock, until, live, events } = follow(server.root);
    await live();
    server.record("handle.issued", { handle: "q:00009", kind: "search" });
    // An hour, and the timer comes before the bytes.
    clock.stall(3_600_000);
    clock.advance(0);
    await until("the event", () => events.length === 1);
    clock.advance(1_500);
    await sleep(20);
    assert.deepEqual([client.phase, server.streams.length], ["live", 1]);
    // And if nothing has arrived, the connection may be one to nobody.
    clock.stall(3_600_000);
    clock.advance(0);
    clock.advance(1_000);
    await until("the end of the patience", () => client.interruption?.why === "silent");
  });
});
