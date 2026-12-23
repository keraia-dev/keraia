// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, test } from "node:test";
import { join } from "node:path";
import { Ledger, LedgerError, systemRuntime } from "@keraia/kernel/core";
import type { StartError } from "../../src/codes.ts";
import { hostOf } from "../../src/start/host.ts";
import { startProcess } from "../support/process.ts";
import { knowLedger } from "../support/project.ts";
import { PATIENT, begin, changeEvents, eventsFile, eventsIn, headFile, listing, lockFile, refusal, usedProject } from "./support.ts";

const sha256 = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const human = { kind: "human", username: "tester" } as const;
/** What the kernel's tool does when a person has said yes. */
const recover = (root: string, options: Parameters<typeof Ledger.recover>[1] = {}) => {
  Ledger.recover(join(root, ".keraia/ledger"), { runtime: { ...systemRuntime, host: hostOf("keraia-kernel") }, ...options }).close();
  knowLedger(root);
};
const withoutPlaces = (files: string[]) => files.filter((name) => !/^\.keraia\/(run|log)/.test(name));
const recoveredIn = (root: string) => eventsIn(root).flatMap((event) => (event.type === "ledger.recovered" ? [event.data] : []));

async function refusedUnchanged(root: string): Promise<StartError> {
  const before = withoutPlaces(listing(root));
  const error = await refusal(root);
  assert.deepEqual(withoutPlaces(listing(root)), before);
  return error;
}

describe("START-06 stale lock and torn end together", () => {
  test("START-06 a failed start keeps both as evidence, and the recovery records both", PATIENT, async () => {
    const root = await usedProject();
    const died = await startProcess(root);
    died.signal("SIGKILL");
    await died.exited;
    const lock = readFileSync(lockFile(root), "utf8");
    changeEvents(root, (bytes) => Buffer.concat([bytes, bytes.subarray(bytes.lastIndexOf(0x0a, -2) + 1, -9)]));

    for (let starts = 0; starts < 2; starts++) assert.equal((await refusedUnchanged(root)).code, "ledger_torn");
    assert.equal(readFileSync(lockFile(root), "utf8"), lock);

    recover(root);
    const types = eventsIn(root).map(({ type }) => type);
    assert.ok(types.includes("ledger.recovered") && types.includes("ledger.lock_recovered"));
    assert.deepEqual(eventsIn(root).flatMap(({ type, data }) => (type === "ledger.lock_recovered" ? [data.pid] : [])), [died.pid]);
    await begin(root);
  });
});

describe("START-07 the last line is torn", () => {
  test("START-07 cut at every byte of the last line: refused with line and length, nothing changed, and the recovery names the bytes", PATIENT, async () => {
    const root = await usedProject();
    const whole = readFileSync(eventsFile(root));
    const head = readFileSync(headFile(root));
    const start = whole.lastIndexOf(0x0a, -2) + 1;
    const line = whole.subarray(0, start).toString("utf8").split("\n").length - 1;
    // The head is written without a sync, so after a power cut it may be the older one.
    const { seq, hash } = eventsIn(root)[line - 1]!;
    for (let length = start + 1; length < whole.length; length++) {
      writeFileSync(eventsFile(root), whole.subarray(0, length));
      writeFileSync(headFile(root), `${JSON.stringify({ seq, hash })}\n`);
      knowLedger(root);
      // Every byte is judged by the kernel; whole starts are made at some of them.
      if (length % 50 === 0 || length === whole.length - 1) {
        const { code, details } = await refusedUnchanged(root);
        assert.deepEqual([code, details], ["ledger_torn", { line, tailBytes: length - start }]);
      } else {
        assert.throws(() => Ledger.open(join(root, ".keraia/ledger")), (error) => error instanceof LedgerError && error.code === "torn" && error.line === line && error.facts["tailBytes"] === length - start);
        assert.equal(readFileSync(eventsFile(root)).length, length);
      }
      recover(root);
      const [record] = recoveredIn(root);
      assert.deepEqual([record!.removedBytes, record!.removedSha256], [length - start, sha256(whole.subarray(start, length))]);
    }
    writeFileSync(eventsFile(root), whole);
    writeFileSync(headFile(root), head);
    knowLedger(root);
    await begin(root);
  });

  test("START-07 a line cut inside of a character is torn, not repaired by decoding it", async () => {
    const root = await usedProject();
    const tail = Buffer.from('{"actor":"Größe').subarray(0, -2);
    assert.equal(tail.at(-1), 0xc3);
    changeEvents(root, (bytes) => Buffer.concat([bytes, tail]));
    const { code, details } = await refusedUnchanged(root);
    assert.deepEqual([code, details["tailBytes"]], ["ledger_torn", tail.length]);
    recover(root);
    assert.equal(recoveredIn(root)[0]!.removedSha256, sha256(tail));
    await begin(root);
  });
});

describe("START-08 damage anywhere else in the ledger", () => {
  const lines = (bytes: Buffer) => bytes.toString("utf8").split("\n").slice(0, -1);
  const text = (all: string[]) => Buffer.from(all.map((line) => `${line}\n`).join(""));
  const variants: [string, (bytes: Buffer) => Uint8Array, line: number][] = [
    ["one bit", (bytes) => { const damaged = Buffer.from(bytes); damaged[damaged.indexOf(0x0a) + 40]! ^= 1; return damaged; }, 1],
    ["a missing line", (bytes) => text(lines(bytes).toSpliced(1, 1)), 1],
    ["a line twice", (bytes) => text(lines(bytes).toSpliced(1, 0, lines(bytes)[1]!)), 2],
    ["two lines in the wrong order", (bytes) => text([0, 2, 1, 3].map((i) => lines(bytes)[i]!)), 1],
    ["zeros in the middle", (bytes) => { const damaged = Buffer.from(bytes); damaged.fill(0, damaged.indexOf(0x0a) + 1, damaged.indexOf(0x0a) + 60); return damaged; }, 1],
    ["a byte order mark", (bytes) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]), 0],
    ["spaces that JSON allows", (bytes) => text(lines(bytes).with(1, lines(bytes)[1]!.replace(":", ": "))), 1],
    ["converted line ends", (bytes) => Buffer.from(bytes.toString("utf8").replaceAll("\n", "\r\n")), 0],
  ];
  for (const [what, change, line] of variants) {
    test(`START-08 ${what}: start and recovery refuse, and change nothing`, async () => {
      const root = await usedProject();
      changeEvents(root, change);
      const { code, details, message } = await refusedUnchanged(root);
      assert.deepEqual([code, details], ["ledger_corrupt", { line }]);
      assert.equal(message.includes("line ends"), what === "converted line ends");
      const before = listing(root);
      assert.throws(() => recover(root, { acceptLostEventsBy: human, acceptUnprovenEndBy: human }), { code: "corrupt" });
      assert.deepEqual(listing(root), before);
    });
  }

  test("START-08 any changed byte is found before anything is written", PATIENT, async () => {
    const root = await usedProject();
    const whole = readFileSync(eventsFile(root));
    let seed = 7;
    for (let round = 0; round < 60; round++) {
      seed = (seed * 48271) % 2147483647;
      const damaged = Buffer.from(whole);
      damaged[seed % (whole.length - 1)]! ^= 1 + (seed % 255);
      if (damaged.equals(whole)) continue;
      writeFileSync(eventsFile(root), damaged);
      knowLedger(root);
      const { code } = await refusal(root);
      // A new LF at the end of the file can look like a torn line. Nothing else can.
      assert.ok(code === "ledger_corrupt" || code === "ledger_torn" || code === "ledger_too_new", code);
      assert.ok(readFileSync(eventsFile(root)).equals(damaged));
      assert.ok(!existsSync(lockFile(root)));
    }
  });
});

describe("START-08 the drive reports an error while the ledger is read", () => {
  const moments: [string, file: (root: string) => string, armedBy: (root: string) => string][] = [
    ["at the first look", eventsFile, eventsFile], ["during the check", eventsFile, (root) => join(root, ".keraia/run/server.json")], ["in the file that names the last event", headFile, headFile],
  ];
  for (const [when, file, armedBy] of moments) {
    test(`START-08 ${when}: that says nothing about the ledger, and the person learns which file it was`, PATIENT, async () => {
      const root = await usedProject();
      const before = [readFileSync(eventsFile(root)), readFileSync(headFile(root))];
      const { line } = await startProcess(root, undefined, ([bun, ...rest]) => ["/usr/bin/env", `BROKEN_FILE=${file(root)}`, `ARMED_BY=${armedBy(root)}`, bun!, "--preload", join(import.meta.dirname, "drive.ts"), ...rest]);
      assert.ok(line && !line.ok, JSON.stringify(line));
      assert.deepEqual([line.error.code, line.error.details], ["ledger_unreadable", { path: file(root) }]);
      assert.match(line.error.message, /drive/);
      assert.deepEqual([readFileSync(eventsFile(root)), readFileSync(headFile(root))], before);
      await (await begin(root)).stop();
    });
  }
});

describe("START-09 the head file is lost, damaged or ahead", () => {
  const write = (text: string) => (root: string) => writeFileSync(headFile(root), text);
  const position = (seq: number, hash: string) => `${JSON.stringify({ seq, hash })}\n`;
  const ZERO = `sha256:${"0".repeat(64)}`;

  test("START-09 a head behind the end is normal", async () => {
    const root = await usedProject(3);
    const { seq, hash } = eventsIn(root)[1]!;
    writeFileSync(headFile(root), position(seq, hash));
    knowLedger(root);
    await begin(root);
    assert.deepEqual(recoveredIn(root), []);
  });

  for (const [what, damage, details] of [["empty", write(""), { head: "damaged" }], ["garbage", write("garbage"), { head: "damaged" }]] as const) {
    test(`START-09 a head that is ${what}: refused, and after a person has accepted the unproven end the ledger says so`, async () => {
      const root = await usedProject();
      damage(root);
      const error = await refusedUnchanged(root);
      assert.deepEqual([error.code, error.details], ["ledger_head_mismatch", details]);
      recover(root, { acceptUnprovenEndBy: human });
      assert.equal(typeof recoveredIn(root)[0]!.unprovenEnd, "object");
      await begin(root);
    });
  }

  test("START-09 a head ahead of the ledger: refused with both numbers, and after a person has accepted the loss it is recorded", async () => {
    const root = await usedProject(3);
    const last = eventsIn(root).at(-1)!.seq;
    changeEvents(root, (bytes) => bytes.subarray(0, bytes.lastIndexOf(0x0a, -2) + 1));
    const error = await refusedUnchanged(root);
    assert.deepEqual([error.code, error.details], ["ledger_truncated", { expected: last, found: last - 1 }]);
    recover(root, { acceptLostEventsBy: human });
    assert.equal(recoveredIn(root)[0]!.lost?.head.seq, last);
    await begin(root);
  });

  test("START-09 a head that contradicts the ledger: refused, and no consent opens it", async () => {
    const root = await usedProject(3);
    writeFileSync(headFile(root), position(1, ZERO));
    const error = await refusedUnchanged(root);
    assert.deepEqual([error.code, error.details], ["ledger_head_mismatch", { head: "other_ledger" }]);
    assert.throws(() => recover(root, { acceptLostEventsBy: human, acceptUnprovenEndBy: human }), { code: "head_mismatch" });
  });
});
