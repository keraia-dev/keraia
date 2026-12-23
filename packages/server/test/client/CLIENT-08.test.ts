// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { LIMITS } from "../../src/limits.ts";
import { PATIENT, canonical, lockFile, runFile } from "../start/support.ts";
import { startProcess } from "../support/process.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { ManualClock } from "../support/seams.ts";
import { scripted } from "./scripted.ts";
import type { Stop } from "./server-child.ts";
import { eventually, follow, meanwhile, seqs, sleep, upTo } from "./support.ts";

describe("CLIENT-08", () => {
  test("CLIENT-08 the waits double from 250 ms to 5 s, and begin again only after everything was there", async () => {
    for (const random of [1, 0.5]) {
      const server = await scripted();
      const seen = follow(server.root, { random: () => random });
      const { client, clock } = seen;
      const at: number[] = [];
      /** The clock goes with the turns of this process, so a busy machine makes no wait longer. */
      const until = async (attempts: number) => { while (at.length < attempts) { await sleep(1); clock.advance(25); } };
      let isWhole = false;
      server.onStream = (stream) => {
        at.push(clock.monotonic());
        server.hello(stream);
        server.history(stream);
        if (isWhole) server.caughtUp(stream);
        stream.end();
      };
      await until(9);
      isWhole = true;
      const { length } = at;
      await until(length + 3);
      const waits = at.slice(1).map((time, index) => time - at[index]!);
      const expected = [250, 500, 1_000, 2_000, 4_000, 5_000, 5_000, 5_000, 5_000, 250, 250].map((ms) => ms * random);
      for (const [index, wait] of waits.entries()) {
        // The clock goes in steps, and a little of it while the connection is made.
        if (index === length - 1) continue;
        const wanted = expected[index]!;
        assert.ok(wait >= wanted && wait < wanted + 600, `wait ${index} with ${random}: ${wait}, not ${wanted}`);
      }
      client.close();
    }
  });

  test("CLIENT-08 nobody listens behind the socket: the client removes nothing, and only the launcher says what to do", async () => {
    const server = await scripted();
    const seen = follow(server.root, { random: () => 0 });
    await seen.live();
    // Node removes the path at the end of a server, a killed one leaves it. A blocked one refuses connections as well.
    const socket = runFile(server.root, "server.sock");
    renameSync(socket, `${socket}.kept`);
    await server.close();
    renameSync(`${socket}.kept`, socket);
    const { ino } = statSync(socket);
    await seen.until("offline", () => seen.client.phase === "offline");
    await meanwhile(seen.clock, 200, 100);
    assert.equal(seen.client.phase, "offline", "without a launcher it goes on trying");
    assert.equal(seen.client.interruption!.why, "refused");
    assert.equal(statSync(socket).ino, ino);
  });

  test("CLIENT-08 overloaded: the client waits as long as the server asks for, and a random part of it", async () => {
    const server = await scripted();
    const at: number[] = [];
    let clock!: ManualClock;
    server.answers.set("/v1/events", () => {
      if (at.push(clock.monotonic()) > 3) return undefined;
      return { status: 503, body: { error: { code: "overloaded", message: "Later.", applied: "not_by_this_attempt", requestId: "", retryAfterMs: 8_000 } } };
    });
    const seen = follow(server.root, { random: () => 0.5, launch: async () => ({ ok: true, instance: "" }) });
    ({ clock } = seen);
    await seen.until("the stream", () => seen.client.phase === "live", 100);
    for (const [index, time] of at.slice(1).entries()) assert.ok(time - at[index]! >= 12_000, `attempt ${index + 2} came after ${time - at[index]!}`);
    assert.equal(seen.launches, 1, "a server that is busy is there");
  });

  test("CLIENT-08 a start takes as long as it takes, as long as it moves", async () => {
    const server = await scripted();
    server.status = { state: "starting", progress: { done: 0, total: 100 }, warnings: [], upstreams: [] };
    const seen = follow(server.root);
    const { client, clock } = seen;
    for (let done = 1; done <= 20; done++) {
      server.status = { ...server.status, progress: { done, total: 100 } };
      await seen.until("the progress", () => client.progress?.done === done);
      clock.advance(20_000);
    }
    assert.equal(client.phase, "checking");
    assert.equal(client.interruption, undefined, "400 s are no reason to give up");
    clock.advance(20_000);
    await sleep(20);
    await seen.until("no patience any more", () => client.interruption?.why === "silent", 200);
    server.status = { state: "ready", warnings: [], upstreams: [] };
    await seen.live();
  });

  test("CLIENT-08 200 clients come at once to a server that does not move, and all of them get everything when it does", PATIENT, async () => {
    const root = canonical(newProject());
    const stop: Stop = { limits: { published: { ...LIMITS.published, streams: 250 } } };
    const server = await startProcess(root, undefined, ([bun]) => [bun!, join(import.meta.dirname, "server-child.ts"), root, JSON.stringify(stop)]);
    for (let n = 0; n < 20; n++) (await server.client.call("changeGlossary", { body: { add: [`Term ${n}`] } })).ok();
    const last = ledgerOf(root).length - 1;
    const [lock, { ino }] = [readFileSync(lockFile(root), "utf8"), statSync(runFile(root, "server.sock"))];

    server.signal("SIGSTOP");
    const clock = new ManualClock();
    let launches = 0;
    const clients = upTo(199).map(() => follow(root, { clock, after: "start", launch: async () => { launches++; return { ok: true, instance: "" }; } }));
    await meanwhile(clock, 200, 100);
    assert.ok(clients.every(({ client }) => client.phase !== "live"));
    server.signal("SIGCONT");
    await eventually(clock, () => `all are live, not ${clients.filter(({ client }) => client.phase !== "live").length}`, () => clients.every(({ client }) => client.phase === "live"), 2);
    for (const seen of clients) assert.deepEqual(seqs(seen), upTo(last));
    assert.ok(launches >= 200);
    assert.equal(readFileSync(lockFile(root), "utf8"), lock);
    assert.equal(statSync(runFile(root, "server.sock")).ino, ino);
  });
});
