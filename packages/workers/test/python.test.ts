// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PythonError, WorkerExtractor, detectSandbox, findPython } from "../src/index.ts";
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

test("a Python that is gone later means no sandbox and no text, and never an unprotected run", { timeout: 60_000 }, async () => {
  const python = { ...await testPython(), executable: "/nonexistent/python" };
  const status = await detectSandbox(python);
  assert.ok(!status.active && status.reason === "does_not_start", JSON.stringify(status));
  const extractor = new WorkerExtractor({ project: tempProject(), python, sandbox: null, retryMs: [] });
  const outcome = await extractor.extract({ format: "html", bytes: new TextEncoder().encode("<p>a"), deadlineMs: 5_000 });
  assert.equal(!outcome.ok && outcome.reason, "worker_unavailable");
  await extractor.close();
});
