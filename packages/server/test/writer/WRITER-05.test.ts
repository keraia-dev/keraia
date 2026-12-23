// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: plain fsync with `device` in health; plain fsync after a failed full flush; a content whose name is synced
// before it; an answer before the sync.

import assert from "node:assert/strict";
import { closeSync, fsyncSync, openSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { Ledger, LedgerError } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import type { LedgerEvent } from "@keraia/schema";
import { headOf, projectWithClaim } from "../commands/support.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { startProcess } from "../support/process.ts";
import { seededRandom, testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";
import { systemSync, volumeSync } from "../../src/writer/sync.ts";
import { FakeDisk, diskSeams, materialize } from "./disk.ts";
import { PATIENT, assertBlobs, scratch, withCore } from "./support.ts";
import { withVolume } from "./volume.ts";

const MAC = process.platform === "darwin";
/** The numbers of macOS, which alone has the full flush. Elsewhere 45 means something else, so its name is checked there only. */
const [ENOTSUP, EIO] = [45, 5];

/** `flush` answers with these numbers, one after the other, and then with 0. */
function volume(...errors: number[]): { sync: ReturnType<typeof volumeSync>; calls: string[]; fd: number } {
  const calls: string[] = [];
  const path = join(scratch(), "file");
  writeFileSync(path, "x");
  const sync = volumeSync(() => { calls.push("full"); return errors.shift() ?? 0; }, () => { calls.push("plain"); });
  return { sync, calls, fd: openSync(path, "r") };
}

describe("WRITER-05 power cut after the answer", () => {
  test("WRITER-05 the first sync decides whether a volume has the full flush, and health tells", PATIENT, async () => {
    const good = volume();
    good.sync.sync(good.fd);
    assert.deepEqual([good.calls, good.sync.durability], [["full"], "device"]);
    const weak = volume(ENOTSUP);
    weak.sync.sync(weak.fd);
    weak.sync.sync(weak.fd);
    assert.deepEqual([weak.calls, weak.sync.durability], [["full", "plain", "plain"], "os"], "it is not asked again");

    const seams = testSeams();
    const root = newProject();
    const { client } = await startTestServer({ root, seams: { ...seams, sync: Object.assign(Object.create(seams.sync), { sync: weak.sync.sync, durability: weak.sync.durability }) } });
    const { ledger, status } = (await client.call("getHealth")).ok();
    assert.deepEqual([ledger!.durability, status.warnings.map(({ code }) => code)], ["os", ["durability_os"]]);
  });

  test("WRITER-05 a flush that fails is an error and never replaced by a plain sync", () => {
    const failing = volume(EIO);
    assert.throws(() => failing.sync.sync(failing.fd), { code: "EIO" });
    // A volume that could do it once does not forget how.
    const later = volume(0, ENOTSUP);
    later.sync.sync(later.fd);
    assert.throws(() => later.sync.sync(later.fd), { errno: ENOTSUP, ...(MAC && { code: "ENOTSUP" }) });
    assert.deepEqual([...failing.calls, ...later.calls], ["full", "full", "full"]);
    assert.equal(later.sync.durability, "device");
  });

  test("WRITER-05 the shipped server uses the full flush, which notices a drive that is gone", { skip: !MAC, ...PATIENT }, async () => {
    const root = newProject();
    const health = (await (await startProcess(root)).client.call("getHealth")).ok();
    assert.equal(health.ledger!.durability, "device");
    withVolume({}, ({ mount, detach }) => {
      const sync = systemSync();
      const fd = openSync(join(mount, "file"), "w+");
      writeSync(fd, "confirmed");
      sync.sync(fd);
      detach();
      fsyncSync(fd); // The plain one still succeeds, and that is why it is not enough.
      assert.throws(() => sync.sync(fd));
      try { closeSync(fd); } catch { /* the volume took it along */ }
    });
  });

  test("WRITER-05 whatever a power cut leaves opens, or asks for a recovery, with everything that was acknowledged", PATIENT, async () => {
    const project = projectWithClaim();
    const { root } = project;
    const disk = new FakeDisk(projectPaths(root).internal);
    const seams = diskSeams(disk, "power");
    const { client, records, core } = await withCore({ root, seams });
    const counts = { states: 0, torn: 0, longer: 0 };
    let failure: unknown;
    const everyState = () => {
      const acknowledged = records.history.head;
      for (const state of disk.states()) {
        counts.states++;
        const folder = join(scratch(), "k");
        materialize(state, folder);
        const events = opened(join(folder, "ledger"), counts);
        assert.equal(events[acknowledged.seq]?.hash, acknowledged.hash, "an acknowledged event is gone");
        if (events.length > acknowledged.seq + 1) counts.longer++;
        for (const { seq, command } of events) if (command) assert.equal(events[seq - command.index + command.count - 1]?.command?.key, command.key, "half a command is in force");
        assertBlobs(root, events, "after a power cut", join(folder, "blobs"));
      }
    };
    // An exception in here would only look like a sync that failed.
    disk.onMoment = () => { try { everyState(); } catch (error) { failure ??= error; } };

    const stream = await client.stream(headOf(root));
    await stream.until("status");
    (await client.call("sendInput", { params: { session: project.session }, body: { text: "One. ".repeat(300), mode: "queue" } })).ok();
    // The same bytes twice: the second time the file is there already.
    for (let count = 0; count < 2; count++) await core.blobs.store("The same prompt for every call.", { class: "public" });
    await core.journal.record((tx) => tx.append({ type: "session.paused", actor: { kind: "kernel", version: "0" }, session: project.session, data: { reason: "user" } }));
    (await client.call("sendInput", { params: { session: project.session }, body: { text: "Two. ".repeat(300), mode: "queue" } })).ok();
    everyState();
    if (failure) throw failure;
    assert.ok(counts.states > 50 && counts.torn > 0 && counts.longer > 0, JSON.stringify(counts));
    assert.equal(ledgerOf(root).length, records.history.head.seq + 1);
  });
});

/** The events of a ledger after a power cut. If it is torn, a recovery has to do. */
function opened(folder: string, counts: { torn: number }): readonly LedgerEvent[] {
  const options = { runtime: { now: () => Date.UTC(2026, 11, 4), random: seededRandom("after"), sync: () => {} } };
  let ledger: Ledger;
  try {
    ledger = Ledger.open(folder, options);
  } catch (error) {
    if (!(error instanceof LedgerError && error.code === "torn")) throw error;
    counts.torn++;
    ledger = Ledger.recover(folder, options);
  }
  ledger.close();
  return ledger.events;
}
