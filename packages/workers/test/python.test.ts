// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { newUlid, systemRuntime } from "@keraia/kernel/core";
import { PythonError, WorkerExtractor, detectSandbox, findPython, shellConfinement } from "../src/index.ts";
import { tempDir, tempProject, testPython } from "./support/env.ts";

const script = (text: string) => {
  const path = join(tempDir(), "python");
  writeFileSync(path, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  return path;
};

test("without a Python that has the workers there is a clear refusal", async () => {
  const cases: [name: string, executable: string, says: RegExp][] = [
    ["not installed", "/nonexistent/python", /\/nonexistent\/python does not run keraia-workers: .*ENOENT/],
    ["found by PATH", "python3", /must be given by an absolute path, got "python3"/],
    ["not a program", join(import.meta.dirname, "python.test.ts"), /does not run keraia-workers: .*EACCES/],
    ["without the package", script("echo \"ModuleNotFoundError: No module named 'keraia_workers'\" >&2; exit 1"), /does not run keraia-workers: .*No module named 'keraia_workers'/],
    ["something else", script("echo hello"), /does not run keraia-workers/],
    ["an answer without facts", script("echo '{}'"), /does not run keraia-workers/],
  ];
  for (const [name, executable, says] of cases) await assert.rejects(findPython(executable), (error) => error instanceof PythonError && says.test(error.message), name);
});

test("a Python of uv is reached through a link beside its folder, and the sandbox starts with it", { timeout: 120_000 }, async () => {
  const { executable, roots } = await testPython();
  const real = realpathSync(executable);
  // As uv lays it out: .venv/bin/python -> <store>/cpython-3.13-<system>/bin/python3.13, and the folder of that is a link to the one of 3.13.x.
  const [store, venv] = [join(tempDir(), "store"), join(tempDir(), "venv")];
  mkdirSync(store);
  symlinkSync(dirname(dirname(real)), join(store, "cpython-3"));
  execFileSync(join(store, "cpython-3/bin", basename(real)), ["-I", "-m", "venv", "--without-pip", "--symlinks", venv]);
  const [version] = readdirSync(join(venv, "lib"));
  writeFileSync(join(venv, "lib", version!, "site-packages/workers.pth"), roots.filter((root) => root !== executable).flatMap((root) => [root, join(root, "lib", version!, "site-packages")]).join("\n"));
  // venv itself would write where the link leads to.
  rmSync(join(venv, "bin/python"));
  symlinkSync(join(store, "cpython-3/bin", basename(real)), join(venv, "bin/python"));
  const python = await findPython(join(venv, "bin/python"));
  const status = await detectSandbox(python);
  assert.ok(status.active, JSON.stringify(status));
  after(() => status.sandbox.close());
  writeFileSync(join(store, "beside"), "text beside the link");
  const program = { command: ["/bin/sh", "-c", `echo runs; cat '${join(store, "beside")}'; ls '${store}'; true`], env: {}, tag: newUlid(systemRuntime), memoryBytes: 2 ** 28, stdin: "ignore" as const, confinement: shellConfinement(tempProject(), [], python) };
  const { child } = await status.sandbox.start(program);
  let said = "";
  child.stdout!.setEncoding("utf8").on("data", (part: string) => { said += part; });
  await new Promise((resolve) => child.once("close", resolve));
  assert.match(said, /^runs\n/);
  // Linux makes a folder of its own there, with the link and nothing else.
  assert.doesNotMatch(said, /beside/, "what lies beside the link is open");
});

test("a Python that is gone later means no sandbox and no text, and never an unprotected run", { timeout: 60_000 }, async () => {
  const python = { ...await testPython(), executable: "/nonexistent/python" };
  const status = await detectSandbox(python);
  assert.ok(!status.active && status.reason === "does_not_start", JSON.stringify(status));
  const extractor = new WorkerExtractor({ project: tempProject(), python, sandbox: null, retryMs: [] });
  const outcome = await extractor.extract({ format: "html", bytes: new TextEncoder().encode("<p>a"), deadlineMs: 5_000 });
  assert.equal(!outcome.ok && outcome.reason, "worker_unavailable");
  await extractor.close();
});
