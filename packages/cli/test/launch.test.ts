// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { lineOf } from "../src/serve/launch.ts";

/** A server that starts something which inherits its output and lives on, and then ends itself. */
async function whileLeftOpen(last: string, check: (said: ReturnType<typeof lineOf>) => Promise<void>): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "krs-launch-"));
  const behind = join(folder, "behind");
  try {
    await check(lineOf(spawn("/bin/sh", ["-c", `sleep 600 & echo $! > "$0"; ${last}`, behind], { stdio: ["ignore", "pipe", "ignore"] })));
    assert.ok(process.kill(Number(readFileSync(behind, "utf8")), 0), "it was there all the time");
  } finally {
    if (existsSync(behind)) process.kill(Number(readFileSync(behind, "utf8")), "SIGKILL");
    rmSync(folder, { recursive: true, force: true });
  }
}

test("a server that ends without its line is noticed, although somebody it has left behind keeps its output open", () => whileLeftOpen("exit 1", async (said) => {
  const answer = await said;
  assert.equal(!answer.ok && answer.error.code, "internal");
}));

test("the line of a server that has ended counts, whoever keeps its output open", () => whileLeftOpen(`echo '{"ok":false,"error":{"code":"locked","message":"x","details":{}}}'`, async (said) => {
  const answer = await said;
  assert.equal(!answer.ok && answer.error.code, "locked");
}));

test("a program that cannot be started is a server without a line", async () => {
  const answer = await lineOf(spawn("/nowhere/keraia", [], { stdio: ["ignore", "pipe", "ignore"] }));
  assert.equal(!answer.ok && answer.error.code, "internal");
});
