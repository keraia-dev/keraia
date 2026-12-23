// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { LedgerEvent } from "@keraia/schema";
import { Ledger, LedgerError } from "../../src/core/index.ts";
import { fakeRuntime, tempDir } from "../support/env.ts";
import { KERNEL, glossary } from "../support/events.ts";

const child = join(import.meta.dirname, "../support/ledger-child.ts");
const LOCK = "ledger.lock";

function newLedger(): string {
  const dir = tempDir();
  Ledger.create(dir, [{ type: "project.initialized", actor: KERNEL, data: { kind: "project", name: "test", format: "keraia/ledger@1" } }], { runtime: fakeRuntime() }).close();
  return dir;
}
const locked = (action: () => unknown) => assert.throws(action, (error: unknown) => error instanceof LedgerError && error.code === "locked");

describe("single writer", () => {
  test("a second open fails while the first is alive, in this process and in another", async () => {
    const dir = newLedger();
    const ledger = Ledger.open(dir);
    locked(() => Ledger.open(dir));
    assert.equal(spawnSync(process.execPath, [child, "hold", dir], { encoding: "utf8" }).stdout, "locked\n");
    ledger.close();
    assert.ok(!existsSync(join(dir, LOCK)));

    const owner = spawn(process.execPath, [child, "hold", dir]);
    await once(owner.stdout, "data");
    locked(() => Ledger.open(dir));
    owner.kill("SIGKILL");
    await once(owner, "exit");
    Ledger.open(dir).close();
  });

  test("reading needs no lock", () => {
    const dir = newLedger();
    const ledger = Ledger.open(dir);
    assert.equal(Ledger.read(dir).length, 1);
    ledger.close();
  });

  test("the lock of a dead process is taken over, and the ledger says so", () => {
    const dir = newLedger();
    const dead = spawnSync(process.execPath, [child, "exit-without-close", dir]);
    assert.ok(existsSync(join(dir, LOCK)));
    const ledger = Ledger.open(dir);
    const event = ledger.events.at(-1) as LedgerEvent<"ledger.lock_recovered">;
    assert.equal(event.type, "ledger.lock_recovered");
    assert.equal(event.data.pid, dead.pid);
    assert.ok(event.data.startedAt);
    ledger.close();
    const again = Ledger.open(dir);
    assert.equal(again.events.length, 2, "a clean lock is not a recovery");
    again.close();
    assert.deepEqual(readdirSync(dir).sort(), ["events.jsonl", "head"]);
  });

  test("this process does not mistake its own recycled PID for a living owner", () => {
    const dir = newLedger();
    const ledger = Ledger.open(dir);
    const own = JSON.parse(readFileSync(join(dir, LOCK), "utf8")) as Record<string, unknown>;
    ledger.close();
    writeFileSync(join(dir, LOCK), JSON.stringify({ ...own, startedAt: "2020-01-01T00:00:00.000Z" }));
    const next = Ledger.open(dir);
    assert.equal(next.events.at(-1)!.type, "ledger.lock_recovered");
    next.close();
  });

  test("a lock from before the last reboot is stale even if its PID is in use", () => {
    const dir = newLedger();
    const ledger = Ledger.open(dir);
    const own = JSON.parse(readFileSync(join(dir, LOCK), "utf8")) as { bootedAt: number };
    ledger.close();
    writeFileSync(join(dir, LOCK), JSON.stringify({ ...own, pid: process.ppid, processStart: undefined, bootedAt: own.bootedAt - 86_400_000 }));
    Ledger.open(dir).close();
    writeFileSync(join(dir, LOCK), JSON.stringify({ ...own, pid: process.ppid, processStart: undefined }));
    locked(() => Ledger.open(dir));
  });

  test("an empty lock file belongs to a starting process until it is old", () => {
    const dir = newLedger();
    writeFileSync(join(dir, LOCK), "");
    locked(() => Ledger.open(dir));
    utimesSync(join(dir, LOCK), 1, 1);
    const ledger = Ledger.open(dir);
    assert.deepEqual((ledger.events.at(-1) as LedgerEvent<"ledger.lock_recovered">).data, { pid: 0 });
    ledger.close();
  });

  test("an unfinished takeover blocks others and names the file to delete", () => {
    const dir = newLedger();
    spawnSync(process.execPath, [child, "exit-without-close", dir]);
    writeFileSync(join(dir, `${LOCK}.takeover`), "");
    assert.throws(() => Ledger.open(dir), /ledger\.lock\.takeover/);
    rmSync(join(dir, `${LOCK}.takeover`));
    Ledger.open(dir).close();
    assert.deepEqual(readdirSync(dir).sort(), ["events.jsonl", "head"]);
  });

  test("an owner whose lock was taken away stops writing", () => {
    const dir = newLedger();
    const ledger = Ledger.open(dir);
    writeFileSync(join(dir, LOCK), "somebody else");
    assert.throws(() => ledger.append([glossary("a")]), (error: unknown) => error instanceof LedgerError && error.code === "lock_lost");
    ledger.close();
    assert.equal(readFileSync(join(dir, LOCK), "utf8"), "somebody else", "close must not remove a lock it does not own");
  });

  test("of many processes racing for a stale lock exactly one wins", async () => {
    const dir = newLedger();
    spawnSync(process.execPath, [child, "exit-without-close", dir]);
    const racers = Array.from({ length: 10 }, () => spawn(process.execPath, [child, "hold", dir]));
    const answers = await Promise.all(racers.map(async (racer) => String((await once(racer.stdout, "data"))[0])));
    for (const racer of racers) racer.kill("SIGKILL");
    await Promise.all(racers.map((racer) => (racer.exitCode === null && racer.signalCode === null ? once(racer, "exit") : undefined)));
    assert.deepEqual(answers.sort(), ["held\n", ...Array<string>(9).fill("locked\n")]);
    assert.equal(Ledger.read(dir).length, 2);
  });
});

test("SIGKILL during appends: every event whose append returned is in the ledger", { timeout: 60_000 }, async () => {
  for (const delay of [50, 120, 200]) {
    const dir = newLedger();
    const writer = spawn(process.execPath, [child, "append-forever", dir]);
    let output = "";
    writer.stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
    await once(writer.stdout, "data");
    await new Promise((resolve) => setTimeout(resolve, delay));
    writer.kill("SIGKILL");
    await once(writer, "close");
    const acknowledged = Number(output.trimEnd().split("\n").at(-1));
    assert.ok(acknowledged > 0);
    let ledger: Ledger;
    try {
      ledger = Ledger.open(dir);
    } catch (error) {
      assert.ok(error instanceof LedgerError && error.code === "torn");
      ledger = Ledger.recover(dir);
    }
    assert.ok(ledger.head.seq >= acknowledged);
    ledger.close();
  }
});
