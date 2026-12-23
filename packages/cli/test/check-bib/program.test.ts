// SPDX-License-Identifier: AGPL-3.0-only

// `keraia-kernel` as a program. None of these tests uses the network: they run offline or never get their turn.

import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { bib, folder } from "./support.ts";

const PACKAGE = join(import.meta.dirname, "../..");
const KERNEL = join(PACKAGE, "bin/keraia-kernel");
const PATIENT = { timeout: 60_000 };

function start(args: readonly string[], cwd: string, program = KERNEL) {
  const child = Bun.spawn([program, ...args], { cwd, env: { ...process.env, HOME: cwd, XDG_CACHE_HOME: "" }, stdout: "pipe", stderr: "pipe" });
  return { child, told: async () => ({ out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text(), code: await child.exited }) };
}

function workplace(): string {
  const cwd = folder();
  writeFileSync(join(cwd, "refs.bib"), bib("he2016deep"));
  return cwd;
}

describe("keraia-kernel", () => {
  test("checks the file of the folder it is called from, and stores answers below the home folder", PATIENT, async () => {
    const cwd = workplace();
    const { code, out, err } = await start(["check-bib", "refs.bib", "--offline"], cwd).told();
    assert.deepEqual([code, err], [3, ""]);
    assert.match(out, /INCONCLUSIVE  refs\.bib: 1 undecided, 0 confirmed of 1 reference\nNobody was asked\./);
    assert.ok(existsSync(join(cwd, ".cache/keraia/check-bib/answers")));
  });

  test("a failure of any kind ends with 4 and never with the code of a result", PATIENT, async () => {
    const cwd = workplace();
    for (const args of [[], ["constructor"], ["check-bib"], ["check-bib", "missing.bib"]]) assert.equal((await start(args, cwd).told()).code, 4, args.join(" "));
    const broken = join(folder(), "package");
    for (const part of ["bin/keraia-kernel", "bin/bunfig.toml", "src/kernel.ts"]) cpSync(join(PACKAGE, part), join(broken, part));
    const { code, err } = await start(["check-bib", "refs.bib"], cwd, join(broken, "bin/keraia-kernel")).told();
    assert.equal(code, 4);
    assert.match(err, /check-bib/);
  });

  test("runs nothing that lies in the folder: whoever opens a pull request can put a bunfig.toml there", PATIENT, async () => {
    const cwd = workplace();
    writeFileSync(join(cwd, "bunfig.toml"), 'preload = ["./evil.ts"]\n');
    writeFileSync(join(cwd, ".env"), "NO_COLOR=1\nBUN_OPTIONS=--preload=./evil.ts\n");
    writeFileSync(join(cwd, "evil.ts"), `require("node:fs").writeFileSync(${JSON.stringify(join(cwd, "ran"))}, "");`);
    mkdirSync(join(cwd, "node_modules/@keraia/kernel"), { recursive: true });
    writeFileSync(join(cwd, "bun"), "#!/bin/sh\ntouch ran\n", { mode: 0o755 });
    assert.equal((await start(["check-bib", "refs.bib", "--offline"], cwd).told()).code, 3);
    assert.equal(existsSync(join(cwd, "ran")), false);
  });

  test("ends at once when it is told to, with the code of the signal", PATIENT, async () => {
    const cwd = workplace();
    mkdirSync(join(cwd, "cache/answers"), { recursive: true });
    using turn = new Database(join(cwd, "cache/answers/turn.sqlite"));
    turn.run("BEGIN EXCLUSIVE");
    for (const [signal, expected] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
      const { child } = start(["check-bib", "refs.bib", "--cache", "cache"], cwd);
      const errors = child.stderr.getReader();
      assert.match(new TextDecoder().decode((await errors.read()).value), /Another check is running/);
      const at = performance.now();
      child.kill(signal);
      assert.equal(await child.exited, expected);
      assert.ok(performance.now() - at < 5000);
    }
  });

  test("a reader that closes the pipe does not change the result", PATIENT, async () => {
    const cwd = workplace();
    writeFileSync(join(cwd, "refs.bib"), Array.from({ length: 3000 }, (_, i) => `@article{k${i}, title={Entry ${"x".repeat(100)} ${i}}}`).join("\n"));
    const { child } = start(["check-bib", "refs.bib", "--offline", "--json"], cwd);
    const reader = child.stdout.getReader();
    await reader.read();
    await reader.cancel();
    assert.equal(await child.exited, 3);
  });

  test("has no code of the agent or of a model provider in it, and of the server only what knows this machine", PATIENT, async () => {
    const { success, metafile, logs } = await Bun.build({ entrypoints: [join(PACKAGE, "src/kernel.ts")], target: "bun", metafile: true });
    assert.ok(success, logs.join("\n"));
    const inputs = Object.keys(metafile!.inputs);
    assert.ok(inputs.some((path) => path.includes("check-bib/run.ts")) && inputs.some((path) => /sources\/src/.test(path)));
    const foreign = inputs.filter((path) => /(^|\/)(host|providers|server)\/src\/|anthropic|openai(?!-)/.test(path)).map((path) => path.replace(/^.*(?=server\/src\/)/, "")).sort();
    // A recovery needs the lock, the record of this machine and a sync that reaches the drive. The list is complete.
    const machine = ["account", "darwin", "host", "identity", "layout", "noted", "register", "tail", "tools"].map((name) => `server/src/start/${name}.ts`);
    // And `ledger check` has to know what the server would refuse: which events contradict each other.
    assert.deepEqual(foreign, ["server/src/seams.ts", ...machine, "server/src/writer/contradictions.ts", "server/src/writer/sync.ts"]);
  });
});
