// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { describe, test } from "node:test";
import { newProject } from "../support/project.ts";
import { PATIENT, eventsOf, startCalls } from "./support.ts";

const memoryOf = (pid: number): number => Number(execFileSync("/bin/ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" })) * 1024;
const MIB = 1 << 20;

describe("WORK-15 a flood of output", () => {
  test("WORK-15 3 GB are read to the end, 8 MiB are kept, and the server answers all the time", PATIENT, async () => {
    const [flood, size] = [3_000_000_000, 4 * MIB];
    const root = newProject();
    // Once before, so that everything that a command needs is loaded.
    const child = await startCalls(root, { calls: [["shell", { command: "echo first" }], ["shell", { command: `head -c ${flood} /dev/zero; echo END` }]], real: true });
    await child.result(0);
    const { client } = child;
    const before = memoryOf(child.pid);
    let [most, slowest, over] = [0, 0, false];
    const done = child.result(1).finally(() => { over = true; });
    while (!over) {
      const begun = performance.now();
      (await client.call("getHealth")).ok();
      slowest = Math.max(slowest, performance.now() - begun);
      most = Math.max(most, memoryOf(child.pid) - before);
    }
    const { content, output, error } = await done;
    assert.equal(error, undefined);
    const { data } = eventsOf(root, "exec.completed").at(-1)!;
    assert.deepEqual([data.exit, data.truncated, data.dropped], [0, true, flood + 4 - 2 * size]);
    assert.equal(output["dropped"], data.dropped);
    assert.match(content, new RegExp(`${data.dropped} bytes from the middle of its output are lost`));
    assert.match(content, /END/, "the end is shown");
    assert.ok(content.length < 30_000);
    assert.ok(slowest < 2_000, `health took ${slowest} ms`);
    // The runtime gives memory back late, so this is no measure of what is kept. It says that a flood of any size takes the same.
    assert.ok(most < 256 * MIB, `memory grew by ${most / MIB} MiB`);
    child.signal("SIGTERM");
    await child.exited;
  });
});
