// SPDX-License-Identifier: AGPL-3.0-only

// What proves that an owner is dead is in packages/kernel/test/core/takeover.test.ts, with facts made for the test. Here
// the system itself is asked, and a server is started.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { LockOwner } from "@keraia/kernel/core";
import { launch as launchDirectly } from "../../../cli/src/serve/launch.ts";
import { publishedServer } from "../../src/client/index.ts";
import { SERVER_PROGRAM, hostOf } from "../../src/start/host.ts";
import { MAIN_COMMAND, eventually } from "./processes.ts";
import { knowLedger, newProject } from "../support/project.ts";
import { ON_MAC, PATIENT, begin, canonical, clientOf, eventsIn, launch, listing, lockFile, onVolume, refusal, scratch } from "./support.ts";

const HOST = hostOf(SERVER_PROGRAM);
/** A living process that is not this one. */
const OTHER = process.ppid;
const LONG_AGO = "2020-01-01T00:00:00.000Z";

/** A lock that this machine could have written, with one thing about it changed. */
function plantLock(root: string, change: Partial<LockOwner>): void {
  writeFileSync(lockFile(root), "");
  const { dev, ino } = statSync(lockFile(root));
  const owner = { pid: OTHER, startedAt: LONG_AGO, host: HOST.name, program: SERVER_PROGRAM, hostId: HOST.id, boot: HOST.boot, start: HOST.startOf(OTHER)!, file: `${dev}:${ino}`, token: "t", ...change };
  writeFileSync(lockFile(root), JSON.stringify(owner));
}

const DEAD: [string, (root: string) => void, pid: number][] = [
  ["whose number belongs to another process now", (root) => plantLock(root, { start: "1" }), OTHER],
  ["whose number belongs to a process of another user now", (root) => plantLock(root, { pid: 1, start: "1" }), 1],
  ["from before the last start of the computer", (root) => plantLock(root, { boot: "earlier" }), OTHER],
  ["that came with a copy of the folder", (root) => plantLock(root, { file: "1:2" }), OTHER],
  ["that nobody has written its name into for a while", (root) => { writeFileSync(lockFile(root), ""); utimesSync(lockFile(root), 1, 1); }, 0],
];

describe("START-05 the owner of the lock cannot be identified", () => {
  test("START-05 the owner lives, although its lock says that it started years ago: refused", async () => {
    const root = canonical(newProject());
    plantLock(root, {});
    const before = listing(root);
    const { code, details } = await refusal(root);
    assert.deepEqual([code, details], ["locked", { pid: OTHER, command: SERVER_PROGRAM }]);
    assert.deepEqual(listing(root), before);
  });

  for (const [what, plant, pid] of DEAD) {
    test(`START-05 a lock ${what} is taken over, and the ledger says so`, async () => {
      const root = canonical(newProject());
      plant(root);
      await begin(root);
      assert.deepEqual(eventsIn(root).flatMap(({ type, data }) => (type === "ledger.lock_recovered" ? [data.pid] : [])), [pid]);
    });
  }

  test("START-05 a lock that nobody can read is for a person, who is told how to remove it", async () => {
    const root = canonical(newProject());
    writeFileSync(lockFile(root), '{"pid": 47');
    utimesSync(lockFile(root), 1, 1);
    const before = listing(root);
    const { code, message } = await refusal(root);
    assert.equal(code, "locked");
    assert.match(message, /rm \.keraia\/ledger\/ledger\.lock/);
    assert.deepEqual(listing(root), before);
    rmSync(lockFile(root));
    await begin(root);
  });

  test("START-05 a server that was killed and that its parent never asked about is dead", PATIENT, async () => {
    const root = canonical(newProject());
    // The shell becomes a program that waits for nobody.
    const parent = spawn("/bin/sh", ["-c", '"$@" >/dev/null 2>&1 & exec sleep 100', "sh", ...MAIN_COMMAND, root], { stdio: "ignore" });
    after(() => { parent.kill("SIGKILL"); });
    await eventually("the server is there", () => publishedServer(root) !== undefined);
    const { pid } = publishedServer(root)!;
    process.kill(pid, "SIGKILL");
    await eventually("the server is a zombie", () => HOST.startOf(pid) === undefined);
    process.kill(pid, 0);
    knowLedger(root);
    await begin(root);
    assert.equal(eventsIn(root).filter(({ type }) => type === "ledger.lock_recovered").length, 1);
  });

  test("START-05 a server that was stopped is not taken for dead: the launcher says that it does not answer, and it goes on later", PATIENT, async () => {
    const root = canonical(newProject());
    const line = await launch(root);
    const { pid } = publishedServer(root)!;
    process.kill(pid, "SIGSTOP");
    try {
      const answer = await launchDirectly(root, { detach: true, restart: false, origins: [] }, 300);
      assert.ok(!answer.ok);
      assert.deepEqual([answer.error.code, answer.error.details, answer.error.offer?.run], ["server_unresponsive", { pid }, ["keraia", "stop"]]);
    } finally {
      process.kill(pid, "SIGCONT");
    }
    assert.deepEqual(await launch(root), line);
    assert.equal(eventsIn(root).filter(({ type }) => type === "ledger.lock_recovered").length, 0);
  });

  test("START-05 on exFAT, which gives a file its number with its first byte, a living owner keeps its lock, also one that it took over", ON_MAC, async () => {
    const limits = { diskFullBytes: 1024 * 1024 };
    await onVolume("ExFAT", {}, async (mount) => {
      const root = join(mount, "p");
      cpSync(newProject(), root, { recursive: true });
      for (const [what, prepare] of [["a new lock", () => {}], ["the lock of a dead process", () => plantLock(root, { start: "1" })]] as const) {
        prepare();
        knowLedger(root);
        const server = await begin(root, { limits });
        const { code, details } = await refusal(root, { limits });
        assert.deepEqual([code, details], ["locked", { pid: process.pid, command: SERVER_PROGRAM }], what);
        (await clientOf(server).call("changeGlossary", { body: { add: [what] } })).ok();
        await server.stop();
      }
    });
  });

  test("START-05 a copy starts although the server of the original lives, and each answers for itself", async () => {
    const root = canonical(newProject());
    const original = await begin(root);
    const copy = join(scratch(), "p");
    cpSync(root, copy, { recursive: true, filter: (path) => !path.endsWith(".sock") });
    assert.equal(readFileSync(lockFile(copy), "utf8"), readFileSync(lockFile(root), "utf8"));
    knowLedger(copy);
    const server = await begin(copy);
    (await clientOf(server).call("changeGlossary", { body: { add: ["copy"] } })).ok();
    assert.equal((await clientOf(original).call("getHealth")).ok().project!.root, root);
    assert.equal((await clientOf(server).call("getHealth")).ok().project!.root, copy);
    assert.deepEqual([eventsIn(root), eventsIn(copy)].map((events) => events.filter(({ type }) => type === "glossary.updated").length), [0, 1]);
  });
});
