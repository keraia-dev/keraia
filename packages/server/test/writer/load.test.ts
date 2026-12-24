// SPDX-License-Identifier: AGPL-3.0-only

// The port `Held`: the lock first, then the socket, then the check of the ledger in slices. What START makes of it for
// people and launchers is in START-01 and START-02.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { Ledger, systemRuntime } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import { StartError } from "../../src/codes.ts";
import type { Health } from "../../src/contract/index.ts";
import { LIMITS } from "../../src/limits.ts";
import type { Site } from "../../src/ports/index.ts";
import { acquire } from "../../src/writer/index.ts";
import { TestClient } from "../support/client.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";

const KERNEL = { kind: "kernel", version: "0.0.0" } as const;
const EVENTS = 6_000;
const eventsFile = (root: string) => join(projectPaths(root).ledger, "events.jsonl");
const lockFile = (root: string) => join(projectPaths(root).ledger, "ledger.lock");
const run = (root: string, name: string) => join(root, ".keraia/run", name);
const clientOf = (root: string) => new TestClient(run(root, "server.sock"), `0.${"0".repeat(16)}`);

/** A project with a ledger of `EVENTS` events and several MB: enough for some dozen slices. */
function largeProject(): string {
  const root = newProject();
  const ledger = Ledger.open(projectPaths(root).ledger);
  ledger.append(Array.from({ length: EVENTS - 1 }, (_, i) => ({ type: "glossary.updated", actor: KERNEL, data: { added: [`term ${i} ${"x".repeat(800)}`], removed: [] } })));
  ledger.close();
  return root;
}
const isStartError = (code: string, line?: number) => (error: unknown) => error instanceof StartError && error.code === code && error.details["line"] === line;

describe("a ledger that is checked while the server is there", () => {
  test("nothing but health is answered before the last line was checked", async () => {
    const root = largeProject();
    const seams = testSeams();
    const held = seams.steps.hold("load.slice");
    const starting = startTestServer({ root, seams });
    await held.reached;
    assert.ok(existsSync(lockFile(root)) && existsSync(run(root, "server.json")));
    assert.throws(() => acquire({ root } as Site, { ...testSeams(), limits: LIMITS }), isStartError("locked"));
    const client = clientOf(root);
    const { status, project, ledger } = (await client.call("getHealth")).ok();
    assert.equal(status.state, "starting");
    assert.ok(status.progress!.done < EVENTS);
    assert.deepEqual([project, ledger], [undefined, undefined]);
    (await client.call("changeGlossary", { body: { add: ["GPT-4"] } })).refused("starting");
    held.release();
    const server = await starting;
    assert.equal((await server.client.call("getHealth")).ok().status.state, "ready");
    assert.deepEqual(ledgerOf(root).slice(EVENTS).map(({ type }) => type), ["config.recorded", "policy.recorded"], "the refused command left no trace");
  });

  test("requests are answered between the slices, and the progress grows", async () => {
    const root = largeProject();
    const seams = testSeams();
    const seen: Health["status"][] = [];
    let polling: Promise<void> | undefined;
    seams.steps.at("load.slice", () => {
      // Not awaited: the check goes on by itself, and only its pauses let the answers through.
      polling = (async () => {
        const client = clientOf(root);
        do seen.push((await client.call("getHealth")).ok().status); while (seen.at(-1)!.state === "starting");
      })();
    });
    await startTestServer({ root, seams });
    await polling;
    const progress = seen.flatMap(({ state, progress }) => (state === "starting" && progress ? [progress] : []));
    assert.ok(new Set(progress.map(({ done }) => done)).size >= 3, `answers during the check: ${JSON.stringify(progress)}`);
    assert.deepEqual(progress.map(({ done }) => done), progress.map(({ done }) => done).toSorted((a, b) => a - b));
    assert.ok(progress.filter(({ done }) => done > 0).every(({ total }) => total === EVENTS));
  });

  test("a damaged last line ends the start: first the socket goes, then the lock, and no byte has changed", async () => {
    const root = largeProject();
    const bytes = readFileSync(eventsFile(root));
    bytes[bytes.length - 100]! ^= 1;
    writeFileSync(eventsFile(root), bytes);
    const seams = testSeams();
    const left: boolean[] = [];
    seams.steps.at("stop.writer", () => { left.push(existsSync(run(root, "server.sock")), existsSync(run(root, "server.json")), existsSync(lockFile(root))); });
    await assert.rejects(startTestServer({ root, seams }), isStartError("ledger_corrupt", EVENTS - 1));
    assert.deepEqual(left, [false, false, true]);
    assert.ok(!existsSync(lockFile(root)));
    assert.deepEqual(readFileSync(eventsFile(root)), bytes);
    assert.ok(seams.steps.passed.includes("start.load") && !seams.steps.passed.includes("start.recover"));
  });

  test("the lock of a dead owner is recorded before anything else", async () => {
    const root = newProject();
    const ledger = Ledger.open(projectPaths(root).ledger, { runtime: { ...systemRuntime, host: testSeams().host! } });
    const own = JSON.parse(readFileSync(lockFile(root), "utf8")) as object;
    ledger.close();
    writeFileSync(lockFile(root), JSON.stringify({ ...own, startedAt: "2020-01-01T00:00:00.000Z" }));
    await startTestServer({ root });
    assert.deepEqual(ledgerOf(root).map(({ type }) => type), ["project.initialized", "ledger.lock_recovered", "config.recorded", "policy.recorded"]);
  });

  test("whoever ends the check early gets the lock back and leaves no file open", async () => {
    const root = largeProject();
    const files = () => readdirSync("/dev/fd").length;
    const before = files();
    const times = 5;
    for (let time = 0; time < times; time++) {
      const held = acquire({ root } as Site, { ...testSeams(), limits: LIMITS });
      let calls = 0;
      await assert.rejects(held.load(() => { if (++calls === 3) throw new Error("stopped"); }), /stopped/);
      assert.equal(calls, 3);
      assert.ok(existsSync(lockFile(root)), "the socket may still be there");
      held.release();
      assert.ok(!existsSync(lockFile(root)));
    }
    // Files of the process itself come and go. One that stayed open each time would not go unnoticed.
    assert.ok(files() < before + times, `${before} open files before, ${files()} afterwards`);
  });
});
