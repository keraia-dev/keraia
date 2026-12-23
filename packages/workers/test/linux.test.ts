// SPDX-License-Identifier: AGPL-3.0-only

// What only Linux needs: a limit on memory that leaves the command as it is, and the end of a namespace. The rules are
// tested everywhere, against stand-ins for `systemd-run` and `/proc`; the last test needs the real ones.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { namespaceOf } from "../src/bubblewrap.ts";
import { Sandbox, memoryScope } from "../src/sandbox.ts";
import { PATIENT, tempDir, testPython } from "./support/env.ts";

describe("a limit on memory", () => {
  /** `systemd-run` as it is, was, and may become. It drops the options and starts what follows `--`. */
  const standIn = (options: { knows: boolean; expands: boolean }) => {
    const path = join(tempDir(), "systemd-run");
    writeFileSync(path, `#!/bin/sh
expands=${options.expands ? 1 : 0}
while [ "$1" != -- ]; do
  case "$1" in --expand-environment=no) ${options.knows ? "expands=0" : 'echo "unrecognized option" >&2; exit 1'};; esac
  shift
done
shift
if [ $expands = 1 ]; then
  for word; do shift; set -- "$@" "$(printf '%s.' "$word" | sed -e 's/\\\${[A-Za-z]*}//g' -e 's/\\$\\$/$/g')"; done
  for word; do shift; set -- "$@" "\${word%.}"; done
fi
exec "$@"
`, { mode: 0o755 });
    return path;
  };

  test("is only used in a way that leaves the command as it is", PATIENT, async () => {
    const [current, old, stubborn] = [standIn({ knows: true, expands: true }), standIn({ knows: false, expands: false }), standIn({ knows: false, expands: true })];
    assert.ok((await memoryScope(current))?.includes("--expand-environment=no"), "systemd 254 and later replaces ${…} unless it is told not to");
    const plain = await memoryScope(old);
    assert.ok(plain && !plain.includes("--expand-environment=no"), "an older one does not know the option and replaces nothing");
    assert.equal(await memoryScope(stubborn), undefined, "without a way that alters nothing there is no limit, and exec.started says so");
    assert.equal(await memoryScope("/nonexistent/systemd-run"), undefined);
  });
});

describe("a namespace", () => {
  const TAG = "org.keraia.run.X";
  type Processes = Record<number, [name: string, state: string, words: string[]]>;
  const proc = (processes: Processes) => {
    const dir = tempDir();
    mkdirSync(join(dir, "sys"));
    for (const [pid, [name, state, words]] of Object.entries(processes)) {
      mkdirSync(join(dir, pid));
      writeFileSync(join(dir, pid, "stat"), `${pid} (${name}) ${state} 1 1 1 0 -1`);
      writeFileSync(join(dir, pid, "cmdline"), words.map((word) => `${word}\0`).join(""));
    }
    mkdirSync(join(dir, "99")); // has ended while we looked
    return dir;
  };

  test("is found by its tag, and counts as gone only if nobody is about to go", () => {
    const words = (tag: string) => ["/usr/bin/bwrap", "--setenv", "KERAIA_RUN", tag, "--", "/bin/sh"];
    const others: Processes = { 5: ["bwrap", "S", words("org.keraia.run.XY")], 6: ["grep", "S", ["grep", TAG]], 7: ["bwrap", "Z", []], 8: ["a) R (b", "S", ["x"]] };
    const look = (more: Processes) => {
      const { pids, certain } = namespaceOf(TAG, "/usr/bin/bwrap", proc({ ...others, ...more }));
      return { pids: pids.sort((a, b) => a - b), certain };
    };
    assert.deepEqual(look({}), { pids: [], certain: true }, "another run, a program that only names the tag, and one that is dead");
    assert.deepEqual(look({ 10: ["bwrap", "S", words(TAG)], 11: ["bwrap", "R", words(TAG)] }), { pids: [10, 11], certain: true });
    assert.deepEqual(look({ 12: ["bwrap", "D", []] }), { pids: [], certain: false }, "its memory is gone, and what it had started may still run");
  });

  test("has ended when `end` returns, although its first process has left the group and does not die with its parent", { ...PATIENT, skip: process.platform === "linux" ? false : "needs /proc" }, async () => {
    const python = await testPython();
    const dir = tempDir();
    // `bwrap` in the moment between `setsid` and the request to die with its parent, for as long as we like.
    const stub = join(dir, "bwrap");
    writeFileSync(stub, `#!${python.executable} -I
import os, signal, time
if os.fork() == 0:
    os.setsid()
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    open("${dir}/init", "w").write(str(os.getpid()))
    os.rename("${dir}/init", "${dir}/ready")
    time.sleep(60)
os.wait()
`, { mode: 0o755 });
    const sandbox = new Sandbox({ kind: "bwrap", version: "0", bwrap: stub, scope: undefined });
    const start = () => sandbox.start({ command: ["/bin/true"], env: {}, confinement: { read: [], write: [], protect: [], programs: "any", cwd: dir }, tag: "early", memoryBytes: 2 ** 30, stdin: "ignore" });
    const ready = async () => { while (!existsSync(join(dir, "ready"))) await sleep(5); };
    const running = await start();
    await ready();
    const init = readFileSync(join(dir, "ready"), "utf8");
    await running.end();
    assert.ok(!existsSync(`/proc/${init}`) || readFileSync(`/proc/${init}/stat`, "utf8").includes(") Z "));

    // The same after the server is gone: only the tag is left to find it by.
    rmSync(join(dir, "ready"));
    const lost = await start();
    await ready();
    const gone = new Promise((resolve) => lost.child.once("exit", resolve));
    lost.child.kill("SIGKILL");
    await gone;
    assert.equal(await sandbox.endLeftovers("other"), 0);
    assert.ok(await sandbox.endLeftovers("early") > 0);
    assert.equal(await sandbox.endLeftovers("early"), 0);
  });
});
