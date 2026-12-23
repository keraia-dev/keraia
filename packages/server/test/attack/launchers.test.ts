// SPDX-License-Identifier: AGPL-3.0-only

// Stops, starts and restarts that several people ask for at the same time.

import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { publishedServer } from "../../src/client/index.ts";
import { type ServerLife, StartInterrupted, createLife } from "../../src/life/index.ts";
import { cursorOf } from "../../src/ports/index.ts";
import { eventually, hasLock, recoveriesOf } from "../life/support.ts";
import { type LauncherLine, PATIENT, canonical, endLater, eventsIn, launch, lockFile, stop, told } from "../start/support.ts";
import { TestClient } from "../support/client.ts";
import { startProcess } from "../support/process.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { RawClient } from "../support/raw.ts";
import { testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

const scripted = async (root: string, ...args: string[]) => {
  const { output } = await told([process.execPath, join(import.meta.dirname, "keraia.ts"), root, "serve", "--detach", ...args], "/");
  endLater(root);
  return JSON.parse(output) as LauncherLine;
};

/** The launcher of ./keraia.ts, whose servers wait in the middle of their start while the project has the file `hold`. */
const held = (root: string) => {
  writeFileSync(join(root, "hold"), String(process.pid));
  return {
    launch: (...args: string[]) => scripted(root, ...args),
    waiting: () => eventually("a server waits in the middle of its start", () => existsSync(join(root, "waiting"))),
    signalled: (count: number) => eventually(`the server has ${count} signals`, () => existsSync(join(root, `signal ${count}`))),
    pid: () => Number(readFileSync(join(root, "waiting"), "utf8")),
    release: () => rmSync(join(root, "hold")),
  };
};

describe("LIFE-02 signals nobody is impatient with", () => {
  // Two clients that both offer a restart; a terminal that closes tells the shell and the server; a stop during a restart.
  for (const [first, second] of [["SIGUSR2", "SIGUSR2"], ["SIGHUP", "SIGHUP"], ["SIGTERM", "SIGHUP"], ["SIGUSR2", "SIGTERM"]] as const) {
    test(`LIFE-02 ${second} after ${first} leaves the stop its time: everything is given back`, PATIENT, async () => {
      const root = newProject();
      const server = await startProcess(root);
      const stream = await server.client.stream();
      await stream.until("status");
      // Bun waits for a connection that says nothing, and the server for one second more. So the stop is still under way.
      const silent = await RawClient.open(server.client.socket);
      await (await server.client.stream()).until("status");
      server.signal(first);
      await sleep(200);
      server.signal(second);
      assert.deepEqual(await server.exited, { code: 0, signal: null });
      assert.equal((await stream.until("bye")).data.reason, first === "SIGUSR2" ? "restarting" : "stopping");
      assert.equal(hasLock(root), false);
      silent.destroy();
      assert.equal((await startProcess(root)).line?.ok, true);
      assert.equal(recoveriesOf(ledgerOf(root)), 0);
    });
  }

  test("LIFE-02 two restarts during the start: nothing is given back before the start has ended", PATIENT, async () => {
    const root = canonical(newProject());
    const program = held(root);
    const line = program.launch();
    await program.waiting();
    for (const count of [1, 2]) {
      process.kill(program.pid(), "SIGUSR2");
      await program.signalled(count);
    }
    await sleep(100);
    // The start goes on and could still write.
    assert.equal(hasLock(root), true);
    program.release();
    assert.equal((await line).ok, true);
    assert.equal(recoveriesOf(ledgerOf(root)), 0);
    assert.equal((await stop(root)).code, 0);
  });
});

describe("LIFE-02 several people end the server at the same time", () => {
  test("LIFE-02 while a start is given up, everybody hears that the server stops, and nobody waits for it", async () => {
    const seams = testSeams();
    let life: ServerLife | undefined;
    const loading = seams.steps.hold("start.load");
    const root = newProject();
    const starting = startTestServer({ root, seams, parts: { createLife: (deps) => life = createLife(deps) } });
    await loading.reached;
    const client = new TestClient(publishedServer(root)!.socket, "start");
    (await client.call("getProject")).refused("starting");
    life!.interrupt();
    assert.equal((await client.call("getHealth")).ok().status.state, "stopping");
    (await client.call("getProject")).refused("stopping");
    (await client.call("changeGlossary", { body: { add: ["GPT-4"] }, seen: cursorOf(ledgerOf(root)[0]!) })).refused("stopping");
    loading.release();
    await assert.rejects(starting, StartInterrupted);
    assert.equal(hasLock(root), false);
  });

  test("LIFE-02 two `keraia stop` are one stop in good order, not one that has lost its patience", PATIENT, async () => {
    const root = canonical(newProject());
    await launch(root);
    const { socket } = publishedServer(root)!;
    const silent = await RawClient.open(socket);
    const stream = await new TestClient(socket, "start").stream();
    await stream.until("status");
    const first = stop(root);
    await stream.until("status", ({ data }) => data.state === "stopping");
    const answers = await Promise.all([first, stop(root)]);
    assert.deepEqual(answers.map(({ code }) => code), [0, 0]);
    assert.equal(hasLock(root), false);
    silent.destroy();
    assert.ok((await launch(root)).ok);
    assert.equal(recoveriesOf(ledgerOf(root)), 0);
    assert.equal((await stop(root)).code, 0);
  });
});

describe("START-03 launchers that get in each other's way", () => {
  test("START-03 a restart by somebody else interrupts the start a launcher waits for: both get the new server", PATIENT, async () => {
    const root = canonical(newProject());
    const program = held(root);
    const first = program.launch();
    await program.waiting();
    const second = program.launch("--restart");
    await program.signalled(1);
    program.release();
    const lines = await Promise.all([first, second]);
    const { instance } = publishedServer(root)!;
    assert.deepEqual(lines, [{ ok: true, instance }, { ok: true, instance }]);
    assert.equal(eventsIn(root).some(({ type }) => type === "ledger.lock_recovered"), false);
    assert.equal((await stop(root)).code, 0);
  });

  test("START-03 others restart the server right after it was ready, before the launcher has seen it, and more often than it tries by itself", PATIENT, async () => {
    const root = canonical(newProject());
    writeFileSync(join(root, "restarts"), "4");
    const line = await scripted(root);
    assert.equal(line.ok, true, JSON.stringify(line));
    assert.equal(readFileSync(join(root, "restarts"), "utf8"), "0");
    assert.equal((await stop(root)).code, 0);
    assert.equal(recoveriesOf(ledgerOf(root)), 0);
  });

  test("START-03 a stop interrupts it: the launcher says so and starts no other server", PATIENT, async () => {
    const root = canonical(newProject());
    const program = held(root);
    const line = program.launch();
    await program.waiting();
    const stopped = stop(root);
    await program.signalled(1);
    program.release();
    const answer = await line;
    assert.equal(answer.ok === false && answer.error.code, "stopping");
    assert.deepEqual([(await stopped).code, publishedServer(root), hasLock(root)], [0, undefined, false]);
  });

  test("START-03 a lock in which nothing stands yet belongs to somebody who is starting: a launcher waits for that", PATIENT, async () => {
    const root = canonical(newProject());
    writeFileSync(lockFile(root), "");
    const line = launch(root);
    assert.equal(await Promise.race([line, sleep(2_000)]), undefined, "the launcher has given up");
    rmSync(lockFile(root));
    const answer = await line;
    assert.deepEqual(answer, { ok: true, instance: publishedServer(root)!.instance });
    assert.equal((await stop(root)).code, 0);
  });
});
