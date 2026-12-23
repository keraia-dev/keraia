// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { LedgerEvent } from "@keraia/schema";
import { Ledger, LedgerError, type LedgerIo, type LedgerOptions } from "../../src/core/index.ts";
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

describe("every step after the takeover may fail or kill the process, and the evidence survives", () => {
  const FIRST = { type: "project.initialized", actor: KERNEL, data: { kind: "project", name: "test", format: "keraia/ledger@1" } } as const;
  const EVENTS = "events.jsonl";

  /** A ledger whose owner died, and the PID of that owner. */
  function abandoned(): { dir: string; pid: number } {
    const dir = newLedger();
    return { dir, pid: spawnSync(process.execPath, [child, "exit-without-close", dir]).pid };
  }
  const recorded = (dir: string) => Ledger.read(dir).filter((event) => event.type === "ledger.lock_recovered").map((event) => event.data.pid);

  /** The ways to get a ledger, each with a state of the folder in which it succeeds. */
  const ways: { name: string; prepare(dir: string): void; run(dir: string, options: LedgerOptions): Ledger }[] = [
    { name: "open", prepare: () => {}, run: (dir, options) => Ledger.open(dir, options) },
    { name: "recover", prepare: (dir) => appendFileSync(join(dir, EVENTS), "torn"), run: (dir, options) => Ledger.recover(dir, options) },
    { name: "create", prepare: (dir) => { rmSync(join(dir, EVENTS)); rmSync(join(dir, "head")); }, run: (dir, options) => Ledger.create(dir, [FIRST], options) },
  ];
  /** Whatever state a failure left behind, this is what a person does next. */
  function repair(dir: string): void {
    rmSync(join(dir, `${LOCK}.takeover`), { force: true });
    if (!existsSync(join(dir, EVENTS))) return Ledger.create(dir, [FIRST], { runtime: fakeRuntime(8) }).close();
    try {
      Ledger.open(dir, { runtime: fakeRuntime(8) }).close();
    } catch (error) {
      assert.ok(error instanceof LedgerError && error.code === "torn", String(error));
      Ledger.recover(dir, { runtime: fakeRuntime(9) }).close();
    }
  }

  for (const { name, prepare, run } of ways) {
    test(`${name} records it`, () => {
      const { dir, pid } = abandoned();
      prepare(dir);
      run(dir, { runtime: fakeRuntime(5) }).close();
      assert.deepEqual(recorded(dir), [pid]);
      assert.ok(!existsSync(join(dir, LOCK)));
      Ledger.open(dir).close();
      assert.deepEqual(recorded(dir), [pid], "once");
    });

    test(`${name} keeps the evidence when any later step fails`, { timeout: 60_000 }, () => {
      let failures = 0;
      for (let failing = 0; ; failing++) {
        const { dir, pid } = abandoned();
        prepare(dir);
        let calls = 0;
        const step = () => { if (calls++ === failing) throw new Error("EIO"); };
        const io: LedgerIo = { write: (fd, bytes, position) => { writeSync(fd, bytes, 0, 20, position); step(); writeSync(fd, bytes, 20, bytes.length - 20, position + 20); } };
        let ledger: Ledger | undefined;
        try {
          ledger = run(dir, { runtime: { ...fakeRuntime(5), sync: step }, io });
        } catch (error) {
          assert.match(String(error), /EIO/, `step ${failing}`);
          failures++;
        }
        ledger?.close();
        repair(dir);
        const pids = recorded(dir);
        assert.ok(pids.length > 0 && pids.every((found) => found === pid), `step ${failing}: ${pids}`);
        assert.ok(!existsSync(join(dir, LOCK)));
        if (calls <= failing) break;
      }
      assert.ok(failures >= 5, `only ${failures} steps were failed`);
    });

    test(`${name} hands the evidence on when it is killed at any later step`, { timeout: 60_000 }, () => {
      let deaths = 0;
      for (let deadly = 0; ; deadly++) {
        const { dir, pid } = abandoned();
        prepare(dir);
        const second = spawnSync(process.execPath, [child, "die-at-sync", dir, name, String(deadly)], { encoding: "utf8" });
        if (second.signal !== "SIGKILL") {
          assert.equal(second.stdout, "done\n", second.stderr);
          break;
        }
        deaths++;
        repair(dir);
        const pids = recorded(dir);
        assert.ok(pids.includes(pid), `killed at sync ${deadly}: ${pids}`);
        assert.ok(pids.every((found) => found === pid || found === second.pid));
      }
      assert.ok(deaths >= 4, `died only ${deaths} times`);
    });
  }

  test("two owners that die one after the other are recorded once each", () => {
    const { dir, pid } = abandoned();
    const second = spawnSync(process.execPath, [child, "exit-without-close", dir]).pid;
    assert.deepEqual(recorded(dir), [pid]);
    Ledger.open(dir).close();
    assert.deepEqual(recorded(dir), [pid, second], "the second lock no longer carries what the ledger already knows");
  });

  test("a disk that refuses to sync from some step on does not keep the lock", () => {
    for (let good = 0; good < 5; good++) {
      const { dir, pid } = abandoned();
      let calls = 0;
      const sync = () => { if (calls++ >= good) throw new Error("EIO"); };
      assert.throws(() => Ledger.open(dir, { runtime: { ...fakeRuntime(), sync } }), /EIO/, `after ${good} syncs`);
      Ledger.open(dir).close();
      assert.ok(recorded(dir).length > 0 && recorded(dir).every((found) => found === pid), `after ${good} syncs`);
    }
  });

  test("a refused open leaves the stale lock and the ledger as they were, and recovery then records both faults", () => {
    const { dir, pid } = abandoned();
    appendFileSync(join(dir, EVENTS), "torn");
    const before = [readFileSync(join(dir, LOCK), "utf8"), readFileSync(join(dir, EVENTS), "utf8")];
    for (let i = 0; i < 2; i++) {
      assert.throws(() => Ledger.open(dir), (error: unknown) => error instanceof LedgerError && error.code === "torn");
      assert.deepEqual([readFileSync(join(dir, LOCK), "utf8"), readFileSync(join(dir, EVENTS), "utf8")], before);
    }
    const ledger = Ledger.recover(dir);
    assert.deepEqual(ledger.events.slice(1).map((event) => event.type), ["ledger.recovered", "ledger.lock_recovered"]);
    ledger.close();
    assert.deepEqual(recorded(dir), [pid]);
  });

  test("an unreadable stale lock is put back with its age, so the next attempt need not wait", () => {
    const dir = newLedger();
    appendFileSync(join(dir, EVENTS), "torn");
    for (const content of ["", "{", JSON.stringify({ pid: 1, startedAt: "x", bootedAt: 0, token: "t", unrecorded: 5 }), JSON.stringify({ pid: 1, startedAt: "x", bootedAt: 0, token: "t" }), JSON.stringify({ pid: 1, startedAt: "x", bootedAt: 0, token: "t", unrecorded: [{ pid: "?" }] })]) {
      writeFileSync(join(dir, LOCK), content);
      utimesSync(join(dir, LOCK), 1, 1);
      assert.throws(() => Ledger.open(dir), (error: unknown) => error instanceof LedgerError && error.code === "torn", content);
      assert.equal(readFileSync(join(dir, LOCK), "utf8"), content);
      assert.equal(statSync(join(dir, LOCK)).mtimeMs, 1000);
    }
    Ledger.recover(dir).close();
    assert.deepEqual(recorded(dir), [0, 0], "nonsense in a lock file must not make the ledger impossible to open");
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
