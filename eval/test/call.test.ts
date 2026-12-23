// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { call } from "../src/call.ts";

/** `sleep` stands for a worker that a tool has started: it has the output of the tool open and outlives it. */
async function run(script: string, limitMs = 20_000) {
  const cwd = mkdtempSync(join(tmpdir(), "keraia-call-"));
  try {
    const output = join(cwd, "stdout.txt");
    const startedAt = Date.now();
    const exit = await call({ argv: ["/bin/sh", "-c", script], cwd, env: { PATH: "/usr/bin:/bin" }, output, limitMs }, 300);
    const [said = "", worker] = readFileSync(output, "utf8").trim().split("\n");
    const ms = Date.now() - startedAt;
    return { exit, said, isAlive: await staysAlive(Number(worker)), ms };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
/** Long enough for a shell to have begun, also on a machine that has much to do. */
const BEGUN_MS = 1_000;
/** A process that was ended keeps its number until the system has taken note of it. By itself this one would live 30 s. */
async function staysAlive(pid: number): Promise<boolean> {
  assert.ok(pid > 1);
  for (const until = Date.now() + 10_000; Date.now() < until; await delay(20)) {
    try { process.kill(pid, 0); } catch { return false; }
  }
  return true;
}

describe("a call of a tool", () => {
  test("ends at its limit with everything that the tool has started, and what was written is kept", async () => {
    const { exit, said, isAlive, ms } = await run("echo begun; sleep 30 & echo $!; wait", BEGUN_MS);
    assert.deepEqual([exit, said, isAlive], ["SIGTERM", "begun", false]);
    assert.ok(ms < 15_000, `${ms} ms`);
  });

  test("ends also if the tool does not listen", async () => {
    const { exit, isAlive } = await run("trap '' TERM; echo begun; sleep 30 & echo $!; while :; do sleep 1; done", BEGUN_MS);
    assert.deepEqual([exit, isAlive], ["SIGKILL", false]);
  });

  test("does not wait for what the tool has left behind, and ends it before the next call", async () => {
    const { exit, isAlive, ms } = await run("echo done; sleep 30 & echo $!; exit 3");
    assert.deepEqual([exit, isAlive], [3, false]);
    assert.ok(ms < 15_000, `${ms} ms`);
  });

  test("says why a tool could not be started", async () => {
    const cwd = tmpdir();
    assert.match(String(await call({ argv: [join(cwd, "no-such-program")], cwd, env: {}, output: "/dev/null", limitMs: 1_000 })), /ENOENT/);
  });
});
