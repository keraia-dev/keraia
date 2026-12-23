// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { cpSync, existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { Ledger, systemRuntime } from "@keraia/kernel/core";
import { freeBytes } from "../../src/start/volume.ts";
import { hostOf } from "../../src/start/host.ts";
import { registerFolder } from "../../src/start/register.ts";
import { acquire } from "../../src/writer/index.ts";
import { eventually } from "./processes.ts";
import { startProcess } from "../support/process.ts";
import { knowLedger, newProject } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { ON_MAC, begin, canonical, changeEvents, edit, eventsFile, eventsIn, launch, listing, lockFile, onVolume, refusal, runFile, scratch, usedProject } from "./support.ts";

const STEPS = ["start.harden", "start.inspect", "start.lock", "lock.judged_stale", "lock.claimed", "lock.acquired", "start.room", "start.load", "start.recover", "commit.enter", "append.before", "append.partial", "sync.before", "sync.after", "start.ready"];

describe("START-11 the start is interrupted, or has no space", () => {
  test("START-11 killed at any step while it took over a lock, the next start needs no person", { timeout: 300_000 }, async () => {
    const root = canonical(newProject());
    let killed = 0;
    let torn = 0;
    for (const [index, step] of STEPS.entries()) {
      // Somebody died before, so that each start is a takeover.
      const died = await startProcess(root);
      assert.ok(died.line?.ok, step);
      died.signal("SIGKILL");
      await died.exited;
      // A setting that changed gives the start something to record.
      edit(join(root, "policy.toml"), `sample_size = ${30 + index} `, `sample_size = ${31 + index} `);
      const fatal = await startProcess(root, { step, from: "" });
      const { signal } = await fatal.exited;
      assert.equal(signal, "SIGKILL", step);
      killed++;
      const line = await launch(root);
      if (!line.ok && line.error.code === "ledger_torn") {
        // Half an append is not for the server to remove (START-07).
        torn++;
        Ledger.recover(join(root, ".keraia/ledger"), { runtime: { ...systemRuntime, host: hostOf("keraia-kernel") } }).close();
        knowLedger(root);
        assert.ok((await launch(root)).ok, step);
      } else {
        assert.ok(line.ok, `${step}: ${JSON.stringify(line)}`);
      }
      const { pid } = JSON.parse(await Bun.file(runFile(root, "server.json")).text()) as { pid: number };
      process.kill(pid, "SIGKILL");
      await eventually("the server is dead", () => hostOf("").startOf(pid) === undefined);
    }
    assert.deepEqual([killed, torn <= 1], [STEPS.length, true]);
    const events = eventsIn(root);
    assert.deepEqual(events.map(({ seq }) => seq), events.map((_, i) => i));
  });

  test("START-11 killed before any sync of a start, whatever it was for: the next start needs no person, and nothing half done is left", { timeout: 300_000 }, async () => {
    const root = canonical(newProject());
    let deaths = 0;
    for (;; deaths++) {
      // Something to record, and a dead owner from the second time on.
      edit(join(root, "policy.toml"), `sample_size = ${30 + deaths} `, `sample_size = ${31 + deaths} `);
      const dying = await startProcess(root, { step: "sync", after: deaths, from: "" });
      const isOver = dying.line !== undefined;
      dying.signal("SIGKILL");
      await dying.exited;
      if (isOver) break;
      const next = await startProcess(root);
      assert.ok(next.line?.ok, `sync ${deaths}: ${JSON.stringify(next.line)}`);
      assert.deepEqual(listing(join(root, ".keraia")).filter((entry) => /\.tmp-|\.probe|\.takeover|run\/\.[0-9a-f]/.test(entry)), [], `sync ${deaths}`);
      next.signal("SIGKILL");
      await next.exited;
    }
    assert.ok(deaths >= 10, `a start has only ${deaths} syncs`);
    const events = eventsIn(root);
    assert.deepEqual(events.map(({ seq }) => seq), events.map((_, i) => i));
  });

  test("START-11 without space the start says how much is there and how much it needs, and leaves nothing", async () => {
    const root = await usedProject();
    const before = listing(root);
    const { code, message, details } = await refusal(root, { machine: { freeBytes: () => 1000 } });
    assert.match(message, /Free space.*outside.*\.keraia.*start again.*recorded is kept/);
    assert.deepEqual([code, details["freeBytes"], Number(details["neededBytes"]) > 1000], ["storage_full", 1000, true]);
    assert.deepEqual(listing(root), before);
    await begin(root);
  });

  test("START-11 with a torn end and less space than the ledger is long, it says that the recovery writes a copy", async () => {
    const root = await usedProject();
    const { neededBytes } = (await refusal(root, { machine: { freeBytes: () => 0 } })).details as { neededBytes: number };
    changeEvents(root, (bytes) => Buffer.concat([bytes, Buffer.from('{"')]));
    const torn = await refusal(root, { machine: { freeBytes: () => neededBytes } });
    assert.equal(torn.code, "storage_full");
    assert.match(torn.message, /new copy of the ledger/);
    assert.ok(Number(torn.details["neededBytes"]) > neededBytes);
    assert.equal((await refusal(root, { machine: { freeBytes: () => neededBytes + 1e6 } })).code, "ledger_torn");
  });

  for (const code of ["ENOSPC", "EDQUOT"]) {
    test(`START-11 ${code} in the middle of a start is storage_full, and the next start succeeds`, async () => {
      const root = canonical(newProject());
      const seams = testSeams();
      seams.steps.fail("start.recover", Object.assign(new Error("a write failed"), { cause: Object.assign(new Error(code), { code }) }));
      assert.equal((await refusal(root, { seams })).code, "storage_full");
      assert.deepEqual([existsSync(lockFile(root)), existsSync(runFile(root, "server.sock")), existsSync(runFile(root, "server.json"))], [false, false, false]);
      await begin(root);
    });
  }

  /** The start is held here, the ledger is open or about to be, and from then on the server does not look around before it is ready. */
  const LOSSES: [what: string, lose: (root: string, space: { bytes: number }) => void, code: string][] = [
    ["the disk is full", (_, space) => { space.bytes = 1000; }, "storage_full"],
    ["the folder was moved", (root) => { renameSync(root, join(scratch(), "moved")); }, "ledger_missing"],
    ["the folder was deleted", (root) => { rmSync(root, { recursive: true }); }, "ledger_missing"],
    ["the lock was deleted", (root) => { rmSync(lockFile(root)); }, "locked"],
    ["the ledger was replaced", (root) => { cpSync(eventsFile(root), `${eventsFile(root)}.new`); renameSync(`${eventsFile(root)}.new`, eventsFile(root)); }, "locked"],
  ];
  for (const step of ["load.slice", "start.recover"]) {
    for (const [what, lose, code] of LOSSES) {
      test(`START-11 ${what} at ${step}: the launcher hears that, not of a mistake of the server, and nothing is left`, async () => {
        const root = await usedProject();
        const space = { bytes: 100 * 1024 ** 3 };
        const seams = testSeams("loss");
        seams.steps.at(step, () => { lose(root, space); });
        const error = await refusal(root, { seams, parts: { acquire: (site, deps) => acquire(site, { ...deps, free: () => space.bytes }) } });
        assert.equal(error.code, code);
        assert.ok(!existsSync(root) || !listing(join(root, ".keraia")).some((entry) => /server\.(sock|json)|\.lock/.test(entry)));
      });
    }
  }

  test("START-11 the disk refuses the first write of a start: the folder cannot be written, and the next start asks nobody", async () => {
    const root = await usedProject();
    edit(join(root, "policy.toml"), "sample_size = 30 ", "sample_size = 31 ");
    const seams = testSeams("eio");
    seams.steps.at("sync.before", () => { seams.sync.failNext(); });
    const { code, details } = await refusal(root, { seams });
    assert.deepEqual([code, details], ["project_read_only", { path: root }]);
    await begin(root);
  });

  /** Leaves no room for another block, and returns the file that takes it. */
  function fillUp(mount: string): string {
    const ballast = join(mount, "ballast");
    for (let size = freeBytes(mount); size > 4096; size = Math.floor(size / 2)) {
      try { writeFileSync(ballast, Buffer.alloc(size), { flag: "a" }); } catch { /* A smaller piece may fit. */ }
    }
    return ballast;
  }

  test("START-11 the volume with what this machine remembers is full: the start tells the space there, not that of the project", ON_MAC, async () => {
    const root = await usedProject();
    await onVolume("APFS", {}, async (mount) => {
      const register = join(mount, "projects");
      cpSync(registerFolder(), register, { recursive: true });
      fillUp(mount);
      const { code, details } = await refusal(root, { machine: { register } });
      assert.equal(code, "storage_full");
      assert.ok((details["freeBytes"] as number) < (details["neededBytes"] as number), JSON.stringify(details));
    });
    await (await begin(root)).stop();
  });

  test("START-11 a volume that is really full: one line, no new file, and everything works after space was made", ON_MAC, async () => {
    const root = await usedProject();
    await onVolume("APFS", {}, async (mount) => {
      const project = join(mount, "p");
      cpSync(root, project, { recursive: true });
      knowLedger(project);
      const ballast = fillUp(mount);
      const before = listing(project);
      const line = await launch(project);
      assert.ok(!line.ok);
      assert.equal(line.error.code, "storage_full");
      assert.deepEqual(Object.keys(line.error.details), ["freeBytes", "neededBytes"]);
      assert.deepEqual(listing(project), before);
      rmSync(ballast);
      const server = await begin(project, { limits: { diskFullBytes: 8 * 1024 * 1024 } });
      await server.stop();
    });
  });
});
