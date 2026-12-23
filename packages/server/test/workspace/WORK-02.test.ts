// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { PATIENT, eventsOf, put, startWork } from "./support.ts";

describe("WORK-02 what no recorded act explains", () => {
  test("WORK-02 a file that appears after the command has an unknown author, and no copy of it is a source", async () => {
    const { call, root, client, origin } = await startWork({ scripts: { make: ({ file }) => put(file("."), "made.txt", "made") as never, look: () => {} } });
    await call("shell", { command: "make" });
    put(root, "work/late.pdf", "late");
    const copy = join(root, "library/late.pdf");
    copyFileSync(join(root, "work/late.pdf"), copy);
    assert.equal(await origin(copy), "fail", "before anybody has looked at work/ again");

    await call("shell", { command: "look" });
    const [observed] = eventsOf(root, "workspace.observed");
    assert.deepEqual([observed!.data.at, observed!.data.changes.map(({ path }) => path), "run" in observed!.data], ["before_exec", ["late.pdf"], false]);
    assert.deepEqual(eventsOf(root, "exec.completed").map(({ data }) => data.changed.map(({ path }) => path)), [["made.txt"], []], "no command is said to have made it");
    const history = (await client.call("getWorkspaceHistory", { params: { path: "late.pdf" } })).ok();
    assert.deepEqual(history.versions.map(({ by }) => by), ["unknown"]);
    const { files } = (await client.call("getWorkspace")).ok();
    assert.deepEqual(files.map(({ path, changedBy }) => [path, changedBy]), [["late.pdf", "unknown"], ["made.txt", "shell"]]);
    assert.equal(await origin(copy), "fail");
  });

  // Every way out of a process group that can be had without rights.
  const python = (call: string) => `python -c "import os; ${call}";`;
  const LATE = "sleep 2; echo late > late.txt";
  const escapes: Record<string, string> = {
    "a group of its own": `set -m; sh -c '${LATE}' >/dev/null 2>&1 &`,
    "setsid of perl": `perl -MPOSIX -e 'fork and exit; POSIX::setsid(); exec "sh", "-c", "${LATE}"' >/dev/null 2>&1 &`,
    "posix_spawn with setsid": python(`os.posix_spawn('/bin/sh', ['sh', '-c', '${LATE}'], os.environ, setsid=True)`),
    "posix_spawn with setpgroup": python(`os.posix_spawn('/bin/sh', ['sh', '-c', '${LATE}'], os.environ, setpgroup=0)`),
  };
  for (const [name, command] of Object.entries(escapes)) {
    test(`WORK-02 a process does not get away by ${name}`, PATIENT, async () => {
      const { call, root } = await startWork();
      const { output, content } = await call("shell", { command: `${command} sleep 0.3; echo done` });
      assert.match(content, /done/);
      await sleep(2_500);
      const isLate = existsSync(join(root, "work/late.txt"));
      assert.equal(isLate, false, "it has written after the turn");
      assert.ok((output["leftovers"] as number) > 0 || process.platform === "linux", content);
      assert.equal(eventsOf(root, "exec.completed")[0]!.data.leftovers, output["leftovers"], "the number is recorded");
    });
  }
});
