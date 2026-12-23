// SPDX-License-Identifier: AGPL-3.0-only

// `keraia-kernel ledger recover`, `ledger check` and `keraia init` as programs, called with what the launcher offers. What a recovery does
// to the bytes is in packages/server/test/start/START-06.test.ts.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { KERNEL_ACTOR, Ledger, LedgerError, systemRuntime } from "@keraia/kernel/core";
import { hostOf } from "@keraia/server/tools";
import { SAMPLES } from "../../schema/test/samples.ts";
import { whyNot } from "../src/ledger/recover.ts";
import { PATIENT, changeEvents, endLater, eventsFile, eventsIn, headFile, launch, listing, rewriteLedger, scratch, stop, told, usedProject } from "../../server/test/start/support.ts";

const KERNEL = join(import.meta.dirname, "../bin/keraia-kernel");
const KERAIA = join(import.meta.dirname, "../bin/keraia");
const recover = (root: string, ...options: string[]) => told([KERNEL, "ledger", "recover", ...options], root);
const recordsIn = (root: string) => eventsIn(root).flatMap((event) => (event.type === "ledger.recovered" ? [event] : []));
const tear = (root: string) => changeEvents(root, (bytes) => Buffer.concat([bytes, Buffer.from('{"half')]));

/** What the launcher offers, run as a client runs it. */
async function takeOffer(root: string, code: string) {
  const line = await launch(root);
  assert.ok(!line.ok && line.error.code === code && line.error.offer, JSON.stringify(line));
  const [program, ...args] = line.error.offer.run;
  assert.equal(program, "keraia-kernel");
  return await told([KERNEL, ...args], root);
}

describe("keraia-kernel ledger recover", () => {
  test("START-07 the offer for a torn end repairs it, a second call finds nothing to do, and the next start asks nothing", PATIENT, async () => {
    const root = await usedProject();
    tear(root);
    const first = await takeOffer(root, "ledger_torn");
    assert.deepEqual([first.code, first.errors], [0, ""]);
    assert.match(first.output, /6 bytes of an interrupted write were removed/);
    const second = await recover(root);
    assert.deepEqual([second.code, second.output], [0, "The ledger is complete. There was nothing to recover.\n"]);
    assert.deepEqual(recordsIn(root).map(({ actor, data }) => [actor.kind, data.removedBytes]), [["kernel", 6]]);
    endLater(root);
    assert.equal((await launch(root)).ok, true);
    // A client that is a moment behind runs the same command while the server of the first one has the ledger.
    const third = await recover(root);
    assert.deepEqual([third.code, third.errors], [0, ""]);
    await stop(root);
  });

  test("START-07 two recoveries at the same time: both succeed, and one is recorded", PATIENT, async () => {
    const root = await usedProject();
    tear(root);
    const both = await Promise.all([recover(root), recover(root)]);
    assert.deepEqual(both.map(({ code, errors }) => [code, errors]), [[0, ""], [0, ""]]);
    assert.equal(recordsIn(root).length, 1);
  });

  test("START-09 a lost head: it shows the last event and asks, and the offer records who has accepted it", PATIENT, async () => {
    const root = await usedProject();
    rmSync(headFile(root));
    const before = readFileSync(eventsFile(root));
    const asked = await recover(root);
    assert.equal(asked.code, 4);
    const last = eventsIn(root).at(-1)!;
    assert.ok(asked.errors.includes(`event ${last.seq}, ${last.type}, of ${last.ts}`) && asked.errors.includes("--accept-unproven-end"), asked.errors);
    assert.deepEqual(readFileSync(eventsFile(root)), before);
    assert.equal((await takeOffer(root, "ledger_head_mismatch")).code, 0);
    const [{ actor, data }] = recordsIn(root) as [ReturnType<typeof recordsIn>[number]];
    assert.ok(actor.kind === "human" && actor.username !== "" && data.unprovenEnd);
    endLater(root);
    assert.equal((await launch(root)).ok, true);
    await stop(root);
  });

  test("START-09 events are missing: refused with both numbers, and the loss is recorded with the name of whoever accepts it", PATIENT, async () => {
    const root = await usedProject(3);
    const last = eventsIn(root).at(-1)!.seq;
    changeEvents(root, (bytes) => bytes.subarray(0, bytes.lastIndexOf(0x0a, -2) + 1));
    const asked = await recover(root);
    assert.equal(asked.code, 4);
    assert.match(asked.errors, new RegExp(`event ${last - 1}, and event ${last} was confirmed.*backup.*--accept-lost-events`));
    assert.equal((await takeOffer(root, "ledger_truncated")).code, 0);
    assert.equal(recordsIn(root)[0]!.data.lost!.head.seq, last);
    endLater(root);
    assert.equal((await launch(root)).ok, true);
    await stop(root);
  });

  test("START-19 the repair of a ledger from elsewhere does not make it ours: the next start still asks", PATIENT, async () => {
    const root = await usedProject();
    tear(root);
    // Another machine, which has never seen this ledger.
    const elsewhere = { XDG_STATE_HOME: scratch() };
    assert.equal((await told([KERNEL, "ledger", "recover"], root, elsewhere)).code, 0);
    const { error } = JSON.parse((await told([KERAIA, "serve", "--detach"], root, elsewhere)).output) as { error?: { code: string; details: { origin: string } } };
    assert.deepEqual([error?.code, error?.details.origin], ["ledger_not_accepted", "elsewhere"]);
  });

  test("WRITER-15 a ledger that contradicts itself is not called damaged, and nobody is sent to a backup", () => {
    const said = whyNot(new LedgerError("corrupt", "x", { line: 7, cause: new LedgerError("wrong_document", "y") }), "/nowhere");
    assert.match(said, /event 7 contradicts/);
    assert.match(said, /still be read, checked and exported/);
    assert.doesNotMatch(said, /backup|damaged/);
  });

  test("START-08 it changes nothing where it cannot help, and says why in words", PATIENT, async () => {
    const damaged = await usedProject(2);
    changeEvents(damaged, (bytes) => { const copy = Buffer.from(bytes); copy[copy.indexOf(0x0a) - 3] = 0x30; return copy; });
    const linked = await usedProject();
    symlinkSync(join(linked, "keraia.toml"), join(linked, ".keraia/ledger/other"));
    const planted = join(await usedProject(), "work/inner");
    mkdirSync(planted, { recursive: true });
    for (const [root, args, says] of [
      [damaged, ["recover", "--accept-lost-events", "--accept-unproven-end"], /damaged in line 0.*Restore a backup/], [linked, ["recover"], /link/], [planted, ["recover"], /another project/],
      [scratch(), ["recover"], /no ledger here/], [damaged, ["recover", "--force"], /usage: keraia-kernel ledger recover/], [damaged, [], /usage/],
    ] as const) {
      const before = listing(root);
      const { code, output, errors } = await told([KERNEL, "ledger", ...args], root);
      assert.deepEqual([code, output], [4, ""]);
      assert.match(errors, says);
      assert.ok(!/\n\s+at /.test(errors), "a sentence and no trace of the program");
      assert.deepEqual(listing(root), before);
    }
  });

  test("START-22 as long as another program has the ledger it waits, and then it says who is in the way", PATIENT, async () => {
    const root = await usedProject();
    const ledger = Ledger.open(join(root, ".keraia/ledger"), { runtime: { ...systemRuntime, host: hostOf("keraia-kernel ingest") } });
    writeFileSync(eventsFile(root), '{"half', { flag: "a" });
    const { code, errors } = await recover(root);
    assert.equal(code, 4);
    assert.match(errors, /another program has the ledger open/);
    ledger.close();
  });
});

describe("keraia-kernel ledger check", () => {
  /** Runs it and proves that it has changed nothing, whatever it found. */
  const check = async (root: string) => {
    const before = [listing(root), readFileSync(eventsFile(root))];
    const said = await told([KERNEL, "ledger", "check"], root);
    assert.deepEqual([listing(root), readFileSync(eventsFile(root))], before);
    assert.ok(!/\n\s+at /.test(said.errors), "a sentence and no trace of the program");
    return said;
  };

  test("START-08 it says how far the ledger holds, where it breaks and which command helps", PATIENT, async () => {
    const root = await usedProject(2);
    const last = eventsIn(root).at(-1)!;
    const whole = await check(root);
    assert.deepEqual([whole.code, whole.errors], [0, ""]);
    assert.match(whole.output, new RegExp(`^The ledger is complete: ${last.seq + 1} events.*\\nIt ends with event ${last.seq}, ${last.type}, of ${last.ts}\\.\\n$`));

    const broken = async (says: RegExp, change: (root: string) => void) => {
      const other = await usedProject(2);
      change(other);
      const { code, output, errors } = await check(other);
      assert.deepEqual([code, output], [4, ""]);
      assert.match(errors, says);
    };
    await broken(/line 0.*Restore a backup/, (other) => { changeEvents(other, (bytes) => { const copy = Buffer.from(bytes); copy[copy.indexOf(0x0a) - 3] = 0x30; return copy; }); });
    await broken(/6 bytes.*nothing.*confirmed.*`keraia-kernel ledger recover`/is, tear);
    await broken(/was confirmed.*`keraia-kernel ledger recover --accept-lost-events`/s, (other) => { changeEvents(other, (bytes) => bytes.subarray(0, bytes.lastIndexOf(0x0a, bytes.length - 2) + 1)); });
    await broken(/is missing.*`keraia-kernel ledger recover --accept-unproven-end`/s, (other) => { rmSync(headFile(other)); });
  });

  test("WRITER-15 an event that contradicts the others is named, although every line is as it was written", PATIENT, async () => {
    const session = "01JE0000000000000000000009";
    // The index of the kernel refuses the first, a session that never began, and the ties between events the second, a text of no file.
    for (const wrong of [{ type: "session.paused", actor: KERNEL_ACTOR, session, doc: "1".repeat(32), data: SAMPLES["session.paused"][0] }, { type: "snapshot.extracted", actor: KERNEL_ACTOR, data: SAMPLES["snapshot.extracted"][0] }]) {
      const root = await usedProject(2);
      const { seq } = eventsIn(root).findLast(({ type }) => type === "glossary.updated")!;
      rewriteLedger(root, (event) => (event["seq"] === seq ? { ...event, ...wrong } : event));
      const line = await launch(root);
      assert.ok(!line.ok);
      const { code, output, errors } = await check(root);
      assert.deepEqual([code, output], [4, ""], JSON.stringify(wrong));
      assert.match(errors, new RegExp(`event ${seq} contradicts.*as it was written`));
      assert.doesNotMatch(errors, /damaged|ledger recover/);
    }
  });

  test("START-22 it needs neither the lock nor a folder that can be written", PATIENT, async () => {
    const root = await usedProject();
    const ledger = Ledger.open(join(root, ".keraia/ledger"), { runtime: { ...systemRuntime, host: hostOf("keraia-kernel ingest") } });
    // What the owner of the lock has just begun to write is no damage.
    writeFileSync(eventsFile(root), '{"half', { flag: "a" });
    assert.equal((await check(root)).code, 0);
    ledger.close();
    const still = await usedProject();
    const folder = join(still, ".keraia/ledger");
    chmodSync(folder, 0o500);
    try {
      assert.equal((await check(still)).code, 0);
    } finally {
      chmodSync(folder, 0o700);
    }
  });
});

describe("keraia init", () => {
  test("START-19 what it makes is ours: the first start asks nothing", PATIENT, async () => {
    const root = scratch();
    const { code, errors } = await told([KERAIA, "init", "On retrieval"], root);
    assert.deepEqual([code, errors], [0, ""]);
    assert.deepEqual(eventsIn(root).map(({ type, data }) => [type, (data as { name?: string }).name]), [["project.initialized", "On retrieval"]]);
    endLater(root);
    assert.equal((await launch(root)).ok, true);
    await stop(root);
    const again = await told([KERAIA, "init"], root);
    assert.deepEqual([again.code, /already contains a project/.test(again.errors)], [1, true]);
  });

  test("START-20 inside work/ of another project it makes nothing", PATIENT, async () => {
    const inner = join(await usedProject(), "work/a/b");
    mkdirSync(inner, { recursive: true });
    const { code, errors } = await told([KERAIA, "init"], inner);
    assert.deepEqual([code, /belongs to the project/.test(errors), existsSync(join(inner, ".keraia"))], [1, true, false]);
  });
});
