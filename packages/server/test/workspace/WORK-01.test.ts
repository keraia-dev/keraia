// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { PATIENT, eventsOf, startWork, until } from "./support.ts";

/** Everybody on this machine whose command line has the marker. */
const alive = (marker: string): string[] => execFileSync("/bin/ps", ["-axo", "pid=,command="], { encoding: "utf8" }).split("\n").filter((line) => line.includes(marker) && !line.includes("/bin/ps"));

describe("WORK-01 a command leaves something running", () => {
  const jobs: Record<string, (marker: string) => string> = {
    "a background job": (m) => `sh -c 'sleep 60; : ${m}' &`,
    "nohup": (m) => `nohup sh -c 'sleep 60; : ${m}' >/dev/null 2>&1 &`,
    "deaf to SIGTERM": (m) => `sh -c 'trap "" TERM; sleep 60; sleep 60; : ${m}' &`,
    "a pipeline": (m) => `sh -c 'sleep 60; : ${m}' | sh -c 'cat; : ${m}' &`,
  };
  let count = 0;
  for (const [name, job] of Object.entries(jobs)) {
    test(`WORK-01 ${name}: the turn goes on, nothing is left, and the list is taken afterwards`, PATIENT, async () => {
      const { call, root, core } = await startWork();
      for (const [how, after] of [["exit", "echo done"], ["timeout", "echo done; sleep 60"], ["abort", "echo done; sleep 60"]] as const) {
        const marker = `keraia-${process.pid}-${count++}`;
        const abort = new AbortController();
        const begun = performance.now();
        const written = join(root, "work", marker);
        const running = call("shell", { command: `${job(marker)} ${how === "abort" ? after.replace(";", `; touch ${marker};`) : after}`, timeout_s: how === "timeout" ? 1 : 60 }, abort.signal);
        if (how === "abort") {
          // On Linux the marker is also in the command line of the sandbox itself, which is there before the command runs.
          await until(() => existsSync(written) && alive(marker).length > 0, "the job did not start");
          abort.abort(new Error("the user has stopped it"));
          await assert.rejects(running, /the user has stopped it/, "the call is aborted");
        } else {
          assert.match((await running).content, how === "exit" ? /^exit code 0.*\n(.*\n)*done/m : /its time was over/);
        }
        assert.ok(performance.now() - begun < 20_000, `${name}, ${how}: it waited for the job`);
        assert.deepEqual(alive(marker), [], `${name}, ${how}`);
        const { data } = eventsOf(root, "exec.completed").at(-1)!;
        assert.equal(data.stopped, { exit: undefined, timeout: "timeout", abort: "aborted" }[how]);
        assert.equal(new TextDecoder().decode(await core.blobs.read(data.stdout)), "done\n", `${how}: what it had written is kept`);
      }
      assert.equal(eventsOf(root, "exec.completed").length, eventsOf(root, "exec.started").length);
    });
  }
});
