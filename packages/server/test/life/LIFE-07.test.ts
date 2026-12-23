// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { OPERATIONS } from "../../src/contract/index.ts";
import { cursorOf } from "../../src/ports/index.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { startProcess } from "../support/process.ts";
import { PATIENT, eventually } from "./support.ts";

const ROOT = join(import.meta.dirname, "../../../..");
const VALUES: Readonly<Record<string, string>> = { document: "a-b", sha256: `sha256:${"0".repeat(64)}`, after: "start" };

/** The program as an installation of its own, which a test may take away. */
function install(): string {
  const place = mkdtempSync(join(tmpdir(), "krs-program-"));
  after(() => { for (const path of [place, `${place}-old`]) rmSync(path, { recursive: true, force: true }); });
  symlinkSync(join(ROOT, "node_modules"), join(place, "node_modules"));
  for (const name of readdirSync(join(ROOT, "packages"))) {
    mkdirSync(join(place, "packages", name), { recursive: true });
    for (const part of ["src", "package.json", "node_modules"]) {
      const from = join(ROOT, "packages", name, part);
      if (existsSync(from)) cpSync(from, join(place, "packages", name, part), { recursive: true, verbatimSymlinks: true });
    }
  }
  return place;
}

describe("LIFE-07 the package changes under a running server", () => {
  test("LIFE-07 all code is loaded at the start: every operation answers after the package is gone, and clients are told to restart", PATIENT, async () => {
    const place = install();
    const root = newProject();
    const server = await startProcess(root, undefined, ([bun, , ...rest]) => [bun!, join(place, "packages/server/src/main.ts"), ...rest]);
    const { client } = server;
    const { version } = JSON.parse(readFileSync(join(place, "packages/server/package.json"), "utf8")) as { version: string };
    // Before the first request, which could load something as well.
    renameSync(place, `${place}-old`);

    const seen = cursorOf(ledgerOf(root).at(-1)!);
    for (const { id, method, path, body } of OPERATIONS.values()) {
      const target = path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(VALUES[name] ?? "01MAH21YM0CXA6HMNSRCPSAD66"));
      const abort = new AbortController();
      const response = body === null
        ? await client.send(method, id === "streamEvents" ? `${target}?after=start` : target, {}, undefined, abort.signal)
        : await client.send(method, target, { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Keraia-Seen": seen }, "{}");
      assert.notEqual(response.status, 500, id);
      if (id !== "streamEvents") await response.arrayBuffer();
      abort.abort();
    }
    assert.ok(!readFileSync(join(root, ".keraia/log/server.log"), "utf8").includes("request_failed"));

    await eventually("the server says that it is older than the program", async () => {
      const health = (await client.call("getHealth")).ok();
      assert.equal(health.version, version);
      return health.status.warnings.some(({ code }) => code === "restart_needed");
    });
    (await client.call("changeGlossary", { body: { add: ["GPT-4"] } })).ok();
    server.signal("SIGTERM");
    assert.equal((await server.exited).code, 0);
  });
});
