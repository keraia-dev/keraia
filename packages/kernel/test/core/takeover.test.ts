// SPDX-License-Identifier: AGPL-3.0-only

// Who may take the place of the owner of a lock, and that only one does.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type Host, Ledger, LedgerError, type LedgerErrorCode, type LockOwner, lockOf } from "../../src/core/index.ts";
import { startIn } from "../../src/core/host.ts";
import { FileLock } from "../../src/core/lock.ts";
import { fakeRuntime, tempDir } from "../support/env.ts";
import { KERNEL } from "../support/events.ts";

const child = join(import.meta.dirname, "../support/ledger-child.ts");
const LOCK = "ledger.lock";
const HERE: Host = { id: "here", name: "a-laptop", program: "a test", boot: "today", startOf: (pid) => (pid === 4711 ? "at nine" : pid === process.pid ? "at ten" : undefined) };
const SOMEBODY = { pid: 4711, startedAt: "2026-12-03T09:00:00.000Z", host: "a-laptop", program: "keraia serve", hostId: "here", boot: "today", start: "at nine", token: "t" };

function newLedger(): string {
  const dir = tempDir();
  Ledger.create(dir, [{ type: "project.initialized", actor: KERNEL, data: { kind: "project", name: "test", format: "keraia/ledger@1" } }], { runtime: fakeRuntime() }).close();
  return dir;
}
/** Leaves the lock of `owner` in a folder, in the file that it names itself. */
function lockedBy(owner: Partial<LockOwner>, dir = tempDir()): string {
  const path = join(dir, LOCK);
  FileLock.acquire(path, { sync() {}, host: HERE });
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), ...SOMEBODY, ...owner }));
  return dir;
}
const acquire = (dir: string, step?: (name: string) => void) => FileLock.acquire(join(dir, LOCK), { sync() {}, host: HERE, ...(step && { step }) });
const refuses = (code: LedgerErrorCode, action: () => unknown) => {
  let refusal: unknown;
  try { action(); } catch (error) { refusal = error; }
  assert.ok(refusal instanceof LedgerError && refusal.code === code, String(refusal));
  return refusal;
};

describe("the lock of a process", () => {
  const cases: [what: string, owner: Partial<LockOwner>, state: string][] = [
    ["that runs", {}, "held"],
    ["that nobody has heard of", { pid: 4712 }, "stale"],
    ["whose number belongs to another one now", { start: "at eight" }, "stale"],
    ["from before the last restart of the machine, whoever has its number", { boot: "yesterday" }, "stale"],
    ["that wrote it into another file, of which this is a copy", { file: "1:1" }, "stale"],
    ["of another computer, although its number is free here", { hostId: "there", pid: 4712 }, "elsewhere"],
    ["of another computer, although the file is another one", { hostId: "there", file: "1:1" }, "elsewhere"],
    ["that could not find out when it had started", { start: "" }, "held"],
    ["that knew this computer only by its name", { hostId: "a-laptop", boot: "" }, "held"],
    ["that knew this computer only by its name, and died", { hostId: "a-laptop", boot: "", pid: 4712 }, "stale"],
    ["that knew its computer only by the name this one has, and wrote it into another file", { hostId: "a-laptop", file: "1:1" }, "elsewhere"],
  ];
  for (const [what, owner, state] of cases) {
    test(`${what} is ${state}`, () => {
      const dir = lockedBy(owner);
      const before = readFileSync(join(dir, LOCK));
      assert.equal(lockOf(dir, HERE).state, state);
      assert.deepEqual(readFileSync(join(dir, LOCK)), before);
      if (state === "stale") return assert.deepEqual(acquire(dir).unrecorded, [{ pid: owner.pid ?? 4711, startedAt: SOMEBODY.startedAt }]);
      const { facts } = refuses(state === "held" ? "locked" : "locked_elsewhere", () => acquire(dir));
      assert.deepEqual(facts, state === "held" ? { pid: 4711, command: "keraia serve" } : { pid: 4712 - (owner.file ? 1 : 0), host: "a-laptop", startedAt: SOMEBODY.startedAt, command: "keraia serve" });
      assert.deepEqual([readFileSync(join(dir, LOCK)), readdirSync(dir)], [before, [LOCK]]);
    });
  }

  test("is not taken for dead because the clock was moved", () => {
    const dir = lockedBy({});
    const now = Date.now;
    try {
      for (const shift of [-11 * 60_000, 11 * 60_000, 86_400_000]) {
        Date.now = () => now() + shift;
        assert.equal(lockOf(dir, HERE).state, "held", `${shift}`);
      }
    } finally {
      Date.now = now;
    }
  });

  test("nobody can name is for a person to remove, and the message says how", () => {
    for (const text of ['{"pid": 47', "\0\0\0\0", "[]", JSON.stringify({ pid: 4712 }), JSON.stringify({ ...SOMEBODY, pid: 4712 })]) {
      const dir = tempDir();
      writeFileSync(join(dir, LOCK), text);
      utimesSync(join(dir, LOCK), 1, 1);
      assert.equal(lockOf(dir, HERE).state, "unclear");
      assert.match(refuses("lock_unclear", () => acquire(dir)).message, /remove it: rm .*ledger\.lock$/);
      assert.equal(readFileSync(join(dir, LOCK), "utf8"), text);
    }
  });

  test("Linux tells a zombie and a recycled number by /proc/<pid>/stat", () => {
    const stat = (state: string, start: number) => `42 (a (b) c) ${state} ${Array.from({ length: 18 }, (_, i) => i).join(" ")} ${start} 1 2`;
    assert.deepEqual([startIn(stat("S", 77)), startIn(stat("Z", 77)), startIn(undefined)], ["77", undefined, undefined]);
  });
});

describe("START-04 two processes take over a stale lock", () => {
  /** Who meets a living claim comes no further than to its judgement, so two never wait at `lock.claimed`. */
  const ORDERS = [["lock.judged_stale"], ["lock.claimed"], ["lock.judged_stale", "lock.judged_stale"], ["lock.judged_stale", "lock.claimed"], ["lock.claimed", "lock.judged_stale"]];
  const dead = () => lockedBy({ pid: 4712 });

  /** Whoever comes to a step of the takeover waits there until the next one is done. */
  function contend(dir: string, [step, ...rest]: readonly string[], owners: FileLock[], refusals: unknown[]): void {
    let waited = false;
    try {
      owners.push(acquire(dir, (name) => {
        if (waited || name !== step) return;
        waited = true;
        contend(dir, rest, owners, refusals);
      }));
    } catch (error) {
      refusals.push(error);
    }
    if (step !== undefined) assert.ok(waited, `nobody came to ${step}`);
  }

  for (const order of ORDERS) {
    test(`START-04 ${order.length + 1} of them, held at ${order.join(" and ")}: one owner, and the others are told so`, () => {
      const dir = dead();
      const owners: FileLock[] = [];
      const refusals: unknown[] = [];
      contend(dir, order, owners, refusals);
      assert.equal(owners.length, 1);
      owners[0]!.assertHeld();
      assert.deepEqual(owners[0]!.unrecorded, [{ pid: 4712, startedAt: SOMEBODY.startedAt }]);
      assert.ok(refusals.length > 0 && refusals.every((error) => error instanceof LedgerError && error.code === "locked"), refusals.join("; "));
      assert.deepEqual(readdirSync(dir), [LOCK]);
    });
  }

  test("START-04 an owner whose failed start gave the stale lock back leaves the way free for exactly one", () => {
    const dir = dead();
    const before = readFileSync(join(dir, LOCK), "utf8");
    let done = false;
    const lock = acquire(dir, (step) => {
      if (step !== "lock.claimed" || done) return;
      done = true;
      refuses("locked", () => acquire(dir));
    });
    lock.release();
    assert.equal(readFileSync(join(dir, LOCK), "utf8"), before);
    acquire(dir).assertHeld();
    refuses("locked", () => acquire(dir));
  });

  for (const step of ["lock.judged_stale", "lock.claimed", "lock.acquired"]) {
    test(`START-04 the winner is killed at ${step}, several times: the next start needs no person, and the ledger names the dead`, () => {
      const dir = newLedger();
      const owner = spawnSync(process.execPath, [child, "exit-without-close", dir]).pid;
      const killed = [1, 2, 3].map(() => {
        const { signal, pid } = spawnSync(process.execPath, [child, "die-at-step", dir, step]);
        assert.equal(signal, "SIGKILL");
        return pid;
      });
      Ledger.open(dir).close();
      const pids = Ledger.read(dir).flatMap((event) => (event.type === "ledger.lock_recovered" ? [event.data.pid] : []));
      // Before the rename nobody but the first one has owned anything.
      assert.deepEqual(pids, step === "lock.acquired" ? [owner, ...killed] : [owner]);
      assert.deepEqual(readdirSync(dir).sort(), ["events.jsonl", "head"]);
    });
  }

  test("START-04 a lock that was replaced before its owner had written its name is not owned by both", () => {
    const dir = tempDir();
    const path = join(dir, LOCK);
    let second: FileLock | undefined;
    // What the second one finds is the file as it is between its creation and the write, left alone for long.
    const sync = () => {
      if (second) return;
      writeFileSync(path, "");
      utimesSync(path, 1, 1);
      second = acquire(dir);
    };
    refuses("locked", () => FileLock.acquire(path, { sync, host: HERE }));
    second!.assertHeld();
  });

  test("START-04 the lock names its own file, so a copy is told from the original", () => {
    const dir = newLedger();
    const ledger = Ledger.open(dir);
    const copy = tempDir();
    for (const name of ["events.jsonl", "head", LOCK]) copyFileSync(join(dir, name), join(copy, name));
    assert.equal(lockOf(dir).state, "held");
    assert.equal(lockOf(copy).state, "stale");
    Ledger.open(copy).close();
    refuses("locked", () => Ledger.open(dir));
    ledger.close();
  });
});
