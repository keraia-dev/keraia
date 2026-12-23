// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { newProject } from "../support/project.ts";
import { PATIENT, eventsOf, startCalls, startWork, until } from "./support.ts";

const sizeOf = (path: string): number => statSync(path, { throwIfNoEntry: false })?.size ?? 0;
const TICK = "sh -c 'while :; do echo x >> child; sleep 0.05; done' & while :; do echo x >> tick; sleep 0.05; done";

describe("WORK-03 the server is killed while a command runs", () => {
  test("WORK-03 the command and its children end with the server, and the next start closes the run", PATIENT, async () => {
    const root = newProject();
    const child = await startCalls(root, { calls: [["shell", { command: TICK }]], real: true });
    const files = ["tick", "child"].map((name) => join(root, "work", name));
    await until(() => files.every((path) => sizeOf(path) > 4), "the command did not start");
    child.signal("SIGKILL");
    await child.exited;
    await sleep(1_000);
    const sizes = files.map(sizeOf);
    await sleep(500);
    assert.deepEqual(files.map(sizeOf), sizes, "it still writes without its server");

    const { call } = await startWork({ root });
    const [started] = eventsOf(root, "exec.started");
    const [observed] = eventsOf(root, "workspace.observed");
    assert.deepEqual([observed!.data.at, observed!.data.run, observed!.data.changes.map(({ path }) => path)], ["recovery", started!.data.run, ["child", "tick"]]);
    assert.match((await call("shell", { command: "echo next" })).content, /next/);
  });

  test("WORK-03 the start ends the processes of the run before it looks at work/ or lets a command begin", PATIENT, async () => {
    const root = newProject();
    const child = await startCalls(root, { calls: [["shell", { command: "make" }]], kill: "work.finished" });
    await child.exited;
    const [begun] = eventsOf(root, "exec.started");
    const order: string[] = [];
    const facts = `sha256:${"0".repeat(64)}` as const;
    await startWork({
      root,
      shell: {
        prepare: () => { order.push("prepare"); return Promise.reject(new Error(facts)); },
        endLeftovers: async (run) => { order.push(`end ${run}`); await sleep(20); order.push("ended"); return 1; },
        files: async () => { order.push("files"); return []; },
      },
    });
    assert.deepEqual(order, [`end ${begun!.data.run}`, "ended", "files"]);
  });

  test("WORK-03 nobody is ended for a number: the ledger has none, and a program of the person lives on", PATIENT, async () => {
    const root = newProject();
    const innocent: ChildProcess = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
    after(() => { innocent.kill("SIGKILL"); });
    const child = await startCalls(root, { calls: [["shell", { command: "echo hello; sleep 60" }]], real: true });
    await until(() => eventsOf(root, "exec.started").length > 0, "the command did not start");
    child.signal("SIGKILL");
    await child.exited;
    assert.doesNotMatch(JSON.stringify(eventsOf(root, "exec.started")[0]!.data), /pid/i);
    await startWork({ root });
    assert.equal(innocent.exitCode ?? innocent.signalCode, null);
  });
});
