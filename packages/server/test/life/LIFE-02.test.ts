// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { CreateModule } from "../../src/ports/index.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { startProcess } from "../support/process.ts";
import { startTestServer } from "../support/server.ts";
import { modules } from "./modules.ts";
import { PATIENT, eventually, hasLock, inScenario, isAlive, recoveriesOf } from "./support.ts";

describe("LIFE-02 the stop takes too long, or a second signal arrives", () => {
  /** A server with a job that goes on whatever anybody says, until the test ends it. */
  async function withDeafJob() {
    const job = Promise.withResolvers<void>();
    let ended = 0;
    const build: CreateModule = ({ jobs, life }) => {
      jobs.start({ kind: "build", equal: "a", run: () => job.promise });
      life.onLeaving("processes", () => { ended++; });
      return {};
    };
    const server = await startTestServer({ parts: { modules: { ...modules, build } } });
    return { ...server, job, processesEnded: () => ended };
  }

  test("LIFE-02 after the deadline the processes are ended, clients hear `bye`, and the lock stays", PATIENT, async () => {
    const { client, job, processesEnded, root, seams, stop } = await withDeafJob();
    const stream = await client.stream();
    await stream.until("status");
    const stopping = stop();
    let failed = false;
    stopping.catch(() => { failed = true; });
    seams.clock.advance(9_999);
    await seams.clock.turn();
    await seams.clock.turn();
    assert.deepEqual([failed, processesEnded()], [false, 0]);
    seams.clock.advance(1);
    await assert.rejects(stopping, /did not stop in time/);
    assert.equal(processesEnded(), 1);
    assert.equal((await stream.rest()).at(-1)?.event, "bye");
    // The job ends after all. That must not set the rest of the stop going: this lock belongs to a server that is about to exit.
    job.resolve();
    for (let turns = 0; turns < 5; turns++) await seams.clock.turn();
    assert.equal(hasLock(root), true);
    assert.deepEqual(seams.steps.passed.filter((step) => step.startsWith("stop.")), ["stop.jobs", "stop.sessions"]);
  });

  test("LIFE-02 processes that do not end get one second more, and no longer", PATIENT, async () => {
    const { seams, stop } = await startTestServer({ parts: { modules: { ...modules, workspace: ({ life }) => { life.onLeaving("processes", () => new Promise(() => {})); return {}; } } } });
    const stopping = stop();
    let failed = false;
    stopping.catch(() => { failed = true; });
    await eventually("the stage of the processes", () => seams.steps.passed.includes("stop.processes"));
    seams.clock.advance(10_000);
    for (let turns = 0; turns < 3; turns++) await seams.clock.turn();
    assert.equal(failed, false);
    seams.clock.advance(1_000);
    await assert.rejects(stopping, /did not stop in time/);
  });

  test("LIFE-02 a process that has to give up exits with 1, and the next start says so", PATIENT, async () => {
    const root = newProject();
    const server = await inScenario(root, "deaf", "400");
    const program = Number(readFileSync(join(root, "pid"), "utf8"));
    assert.equal(isAlive(program), true);
    server.signal("SIGTERM");
    assert.deepEqual(await server.exited, { code: 1, signal: null });
    await eventually("the program is gone", () => !isAlive(program));
    assert.equal(hasLock(root), true);
    const next = await startProcess(root);
    assert.equal(next.line?.ok, true);
    assert.equal(recoveriesOf(ledgerOf(root)), 1);
  });

  for (const second of ["SIGTERM", "SIGINT"] as const) {
    test(`LIFE-02 a second signal, ${second}, ends the patience at once`, PATIENT, async () => {
      const root = newProject();
      // With the deadline of the contract, ten seconds: longer than this test waits.
      const server = await inScenario(root, "deaf");
      const program = Number(readFileSync(join(root, "pid"), "utf8"));
      const begun = performance.now();
      server.signal("SIGTERM");
      await new Promise((resolve) => { setTimeout(resolve, 100); });
      server.signal(second);
      assert.deepEqual(await server.exited, { code: 1, signal: null });
      assert.ok(performance.now() - begun < 5_000);
      await eventually("the program is gone", () => !isAlive(program));
      assert.equal(hasLock(root), true);
    });
  }

  test("LIFE-02 a stop before the server is ready gives everything back", PATIENT, async () => {
    const root = newProject();
    const starting = inScenario(root, "slow start");
    await eventually("the start waits", () => existsSync(join(root, "waiting")));
    const { pid } = JSON.parse(readFileSync(join(root, ".keraia/run/server.json"), "utf8")) as { pid: number };
    process.kill(pid, "SIGTERM");
    const server = await starting;
    assert.equal(server.line?.ok === false && server.line.error.code, "stopping");
    assert.deepEqual(await server.exited, { code: 1, signal: null });
    assert.equal(readFileSync(join(root, "locked"), "utf8"), "true");
    assert.deepEqual([hasLock(root), readdirSync(join(root, ".keraia/run"))], [false, []]);
    assert.equal((await startProcess(root)).line?.ok, true);
    assert.equal(recoveriesOf(ledgerOf(root)), 0);
  });

  test("LIFE-02 a stop at any step of a start: the one line is true, nothing is left, and the next start has nothing to say", PATIENT, async () => {
    const steps = ["harden", "inspect", "lock", "room", "load", "recover", "ready"].map((name) => `start.${name}`);
    for (const step of [...steps, "lock.acquired", "load.slice", "recovery.settings", "sync.before", "publish.after"]) {
      const root = newProject();
      const server = await inScenario(root, "stopped", step);
      const { code } = await server.exited;
      // Within a commit nobody hears a signal, and then the server may be ready before anybody does.
      assert.deepEqual(server.line?.ok ? ["ready", code] : [server.line?.error.code, code], server.line?.ok ? ["ready", 0] : ["stopping", 1], `${step} ${server.log()}`);
      const run = join(root, ".keraia/run");
      assert.deepEqual([hasLock(root), existsSync(run) ? readdirSync(run) : []], [false, []], step);
      assert.equal((await startProcess(root)).line?.ok, true, step);
      assert.equal(recoveriesOf(ledgerOf(root)), 0, step);
    }
  });

  test("LIFE-02 Ctrl-C in a terminal stops the server in good order", PATIENT, async () => {
    const root = newProject();
    let shown = "";
    const server = Bun.spawn([process.execPath, join(import.meta.dirname, "../../src/main.ts"), root], {
      env: process.env,
      terminal: { data: (_terminal, bytes) => { shown += Buffer.from(bytes).toString("utf8"); } },
    });
    await eventually("the server says that it is there", () => shown.includes('"ok":true'));
    server.terminal!.write("\x03");
    assert.equal(await server.exited, 0);
    assert.equal(hasLock(root), false);
  });

  test("LIFE-02 whatever the server starts has a session of its own, so that Ctrl-C reaches the server only", () => {
    const folder = join(import.meta.dirname, "../../..");
    const starts = ["workers/src/sandbox.ts", "workers/src/guard.ts", "providers/src/cli/process.ts"]
      .flatMap((path) => readFileSync(join(folder, path), "utf8").split("\n").filter((line) => /(?<!\w)spawn\(/.test(line)));
    assert.ok(starts.length >= 3);
    for (const line of starts) assert.match(line, /detached: true/);
  });
});
