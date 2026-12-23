// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { linkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { carryOver, eventsOf, put, refusedWith, startWork } from "./support.ts";

describe("WORK-20 a command has run, and the files cannot be listed after it", () => {
  test("WORK-20 the agent hears that the command ran, and nothing the command made passes for a file of the person", async () => {
    let ran = 0;
    const { call, root, origin, core } = await startWork({ scripts: {
      damage: ({ file, out }) => { ran += 1; put(root, "work/made.pdf", "made"); linkSync(join(root, "keraia.toml"), file("second-name")); out("done\n"); },
      look: () => {},
    } });
    await assert.rejects(call("shell", { command: "damage" }), refusedWith("manifest_failed", /exit code 0[\s\S]*done\n[\s\S]*The command has run\b[\s\S]*second-name/));
    const [completed] = eventsOf(root, "exec.completed");
    assert.deepEqual([ran, eventsOf(root, "exec.started").length, eventsOf(root, "exec.completed").length], [1, 1, 1]);
    assert.deepEqual([completed!.data.exit, completed!.data.after, completed!.data.changed], [0, undefined, []], "the end is recorded, and that nobody knows the files");
    assert.equal(new TextDecoder().decode(await core.blobs.read(completed!.data.stdout)), "done\n", "a person can still read what it has printed");
    // As long as it is so, no command begins, and the refusal says that this one did not run.
    await assert.rejects(call("shell", { command: "damage" }), refusedWith("manifest_failed", /did not run[\s\S]*second-name/));
    assert.equal(ran, 1);
    assert.notEqual(await origin(carryOver(root, "made.pdf")), "pass");
    // Then the next look closes the run and names it.
    rmSync(join(root, "work/second-name"));
    await call("shell", { command: "look" });
    assert.deepEqual(eventsOf(root, "workspace.observed").map(({ data }) => [data.at, data.run]), [["before_exec", eventsOf(root, "exec.started")[0]!.data.run]]);
  });

  test("WORK-20 a command that was stopped is recorded with the reason, and a call that is aborted ends as aborted", async () => {
    const stop = new AbortController();
    const { call, root } = await startWork({ scripts: {
      damage: ({ file }) => { linkSync(join(root, "keraia.toml"), file("second-name")); stop.abort(new Error("the person")); },
    } });
    await assert.rejects(call("shell", { command: "damage" }, stop.signal), /the person/);
    assert.deepEqual(eventsOf(root, "exec.completed").map(({ data }) => [data.stopped, data.after]), [["aborted", undefined]]);
  });

  test("WORK-07 a command that comes while the shell has another one did not run, and the agent learns why", async () => {
    const { call, root } = await startWork({ scripts: {}, shell: { prepare: () => Promise.reject(Object.assign(new Error("another command is running in work/"), { code: "busy" })), endLeftovers: async () => 0, sandbox: async () => ({ active: true, kind: "sandbox-exec", version: "0" }) } });
    await assert.rejects(call("shell", { command: "true" }), refusedWith("limit_reached", /Another command is still running[\s\S]*did not run/));
    assert.equal(eventsOf(root, "exec.started").length, 0);
  });
});
