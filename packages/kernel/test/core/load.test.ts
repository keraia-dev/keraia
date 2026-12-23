// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { LedgerEvent } from "@keraia/schema";
import { Ledger, LedgerError, type LedgerErrorCode, type LoadProgress, readChain } from "../../src/core/index.ts";
import { finish, readLedger, scanLedger } from "../../src/core/ledger-file.ts";
import { fakeRuntime, tempDir } from "../support/env.ts";
import { KERNEL, glossary } from "../support/events.ts";
import { Random } from "../support/random.ts";

const EVENTS = "events.jsonl";
const LOCK = "ledger.lock";
const options = { runtime: fakeRuntime(7) };

/** A closed ledger with one glossary event per term after the first event. */
function ledgerOf(terms: readonly string[]): string {
  const dir = tempDir();
  const ledger = Ledger.create(dir, [{ type: "project.initialized", actor: KERNEL, data: { kind: "project", name: "test", format: "keraia/ledger@1" } }], { runtime: fakeRuntime() });
  ledger.append(terms.map(glossary));
  ledger.close();
  return dir;
}
/** Enough events for several steps. */
const large = (): string => ledgerOf(Array.from({ length: 1799 }, (_, i) => `term ${i} é😀`));
const bytesOf = (dir: string): Buffer => readFileSync(join(dir, EVENTS));

const refuses = (code: LedgerErrorCode, action: () => unknown, message?: string) =>
  assert.throws(action, (error: unknown) => error instanceof LedgerError && error.code === code, message);

/** Runs `between` after every step, and returns what the steps said and gave. */
function drive(steps: Generator<LoadProgress, Ledger>, between: (progress: LoadProgress) => void = () => {}): Ledger {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    between(step.value);
  }
}

/** The lock of a process that died, as this process would have left it before its last start. */
function abandon(dir: string): string {
  const ledger = Ledger.open(dir, options);
  const own = JSON.parse(readFileSync(join(dir, LOCK), "utf8")) as object;
  ledger.close();
  const stale = JSON.stringify({ ...own, startedAt: "2020-01-01T00:00:00.000Z" });
  writeFileSync(join(dir, LOCK), stale);
  return stale;
}

describe("a ledger that is locked first and checked in steps", () => {
  test("is ours before a line was read, and a damaged last line is still found", () => {
    const dir = large();
    const bytes = bytesOf(dir);
    bytes[bytes.length - 100]! ^= 1;
    writeFileSync(join(dir, EVENTS), bytes);
    const locked = Ledger.lock(dir, options);
    refuses("locked", () => Ledger.lock(dir));
    const steps: number[] = [];
    assert.throws(() => drive(locked.load(), ({ done }) => { steps.push(done); }), (error: unknown) => error instanceof LedgerError && error.code === "corrupt" && error.line === 1799);
    assert.ok(steps.at(-1)! >= 1000, "the lines before it were checked");
    refuses("locked", () => Ledger.open(dir), "whoever took the lock may have something to clean up before others come");
    locked.release();
    assert.ok(!existsSync(join(dir, LOCK)));
    assert.deepEqual(bytesOf(dir), bytes);
  });

  test("tells how many events are checked, at most 500 in one step", () => {
    const dir = large();
    const seen: LoadProgress[] = [];
    const ledger = drive(Ledger.lock(dir, options).load(), (progress) => { seen.push(progress); });
    const checking = seen.slice(seen.findLastIndex(({ done }) => done === 0));
    assert.ok(checking.length > 4);
    for (const [i, { done, total }] of checking.entries()) {
      assert.equal(total, 1800);
      if (i > 0) assert.ok(done > checking[i - 1]!.done && done - checking[i - 1]!.done <= 500, `${checking[i - 1]!.done} to ${done}`);
    }
    assert.equal(checking.at(-1)!.done, 1800);
    assert.equal(ledger.events.length, 1800);
    ledger.append([glossary("goes on")]);
    ledger.close();
    assert.equal(Ledger.read(dir).length, 1801);
  });

  test("is written to by the last step only, which records the dead owner", () => {
    const dir = large();
    abandon(dir);
    const before = bytesOf(dir);
    const ledger = drive(Ledger.lock(dir, options).load(), () => assert.deepEqual(bytesOf(dir), before));
    assert.deepEqual(ledger.events.slice(1800).map(({ type }) => type), ["ledger.lock_recovered"]);
    ledger.close();
  });

  test("given back in the middle, it can never be opened, and the evidence of a dead owner is back", () => {
    for (const dead of [true, false]) {
      const dir = large();
      const stale = dead ? abandon(dir) : undefined;
      const locked = Ledger.lock(dir, options);
      const steps = locked.load();
      for (let i = 0; i < 6; i++) assert.ok(!steps.next().done);
      locked.release();
      assert.equal(existsSync(join(dir, LOCK)) ? readFileSync(join(dir, LOCK), "utf8") : undefined, stale);
      const next = Ledger.open(dir, options);
      const after = bytesOf(dir);
      refuses("lock_lost", () => drive(steps));
      assert.deepEqual(bytesOf(dir), after);
      next.append([glossary("the new owner is not disturbed")]);
      next.close();
    }
  });

  test("a line that somebody else adds during the check is noticed before the first append", () => {
    const dir = large();
    let added = false;
    const ledger = drive(Ledger.lock(dir, options).load(), ({ done }) => {
      if (done > 0 && !added) appendFileSync(join(dir, EVENTS), "{}\n");
      added ||= done > 0;
    });
    assert.ok(added);
    assert.equal(ledger.events.length, 1800);
    refuses("foreign_write", () => ledger.append([glossary("a")]));
    ledger.close();
  });

  test("leaves no file open, however it ends", () => {
    const dir = large();
    const broken = ledgerOf(["a"]);
    appendFileSync(join(broken, EVENTS), "torn");
    const open = () => readdirSync("/dev/fd").length;
    const before = open();
    const failingSync = (good: number) => { let calls = 0; return { runtime: { ...options.runtime, sync: () => { if (calls++ >= good) throw new Error("EIO"); } } }; };
    refuses("torn", () => Ledger.open(broken));
    assert.throws(() => Ledger.open(dir, failingSync(0)), /EIO/);
    const locked = Ledger.lock(dir, options);
    const steps = locked.load();
    steps.next();
    steps.next();
    assert.throws(() => steps.throw(new Error("stopped")), /stopped/);
    locked.release();
    abandon(dir);
    for (let good = 0; good < 5; good++) assert.throws(() => Ledger.open(dir, failingSync(good)), /EIO/, `after ${good} syncs`);
    Ledger.open(dir, options).close();
    assert.equal(open(), before);
  });
});

describe("reading in pieces", () => {
  /** The same file, read as a whole: the events, or the refusal. */
  const outcome = (read: () => readonly unknown[]): unknown => {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof LedgerError)) throw error;
      return [error.code, error.line, error.message];
    }
  };
  const inPieces = (bytes: Uint8Array, step: { events: number; bytes: number }) => () => {
    const { chain } = finish(scanLedger((from, length) => bytes.subarray(from, from + length), bytes.length, step));
    chain.assertWhole(bytes.length);
    return chain.items;
  };

  test("property: pieces of any size give what the whole file gives, cut or complete", () => {
    const whole = bytesOf(ledgerOf(["é", "😀 b", "c".repeat(900)]));
    const longest = Math.max(...whole.toString("utf8").split("\n").map((line) => Buffer.byteLength(line)));
    const complete = outcome(() => readChain(whole)) as LedgerEvent[];
    assert.equal(complete.length, 4);
    for (let bytes = 1; bytes <= longest + 2; bytes++) for (const events of [1, 3, 500]) assert.deepEqual(outcome(inPieces(whole, { events, bytes })), complete, `${bytes} bytes, ${events} events`);
    for (let cut = 0; cut < whole.length; cut++) {
      const part = whole.subarray(0, cut);
      for (const bytes of [1 + (cut % 97), 300, whole.length]) assert.deepEqual(outcome(inPieces(part, { events: 2, bytes })), outcome(() => readChain(part)), `cut at ${cut}, ${bytes} bytes`);
    }
  });

  test("a step reads one piece, and more only for a line that is longer", () => {
    const bytes = bytesOf(ledgerOf(["a", "b".repeat(5000), ...Array<string>(40).fill("c")]));
    const long = bytes.indexOf("\n", bytes.indexOf("\n") + 1) + 1;
    const reads: { from: number; length: number }[] = [];
    finish(scanLedger((from, length) => { reads.push({ from, length }); return bytes.subarray(from, from + length); }, bytes.length, { events: 500, bytes: 1000 }));
    assert.deepEqual([...new Set(reads.filter(({ length }) => length > 1000).map(({ from }) => from))], [long]);
  });

  test("property: a changed byte of a large file is found, in the same line as in the whole file", () => {
    // Lines longer than one piece, among many short ones.
    const dir = ledgerOf(Array.from({ length: 900 }, (_, i) => (i % 300 === 150 ? "x".repeat(700_000) : `term ${i}`)));
    const original = bytesOf(dir);
    assert.deepEqual(Ledger.read(dir), readChain(original));
    const random = new Random(5);
    for (let i = 0; i < 12; i++) {
      const bytes = Buffer.from(original);
      const at = random.int(0, bytes.length - 1);
      bytes[at]! ^= random.int(1, 255);
      writeFileSync(join(dir, EVENTS), bytes);
      const expected = outcome(() => readChain(bytes));
      assert.equal(typeof (expected as unknown[])[1], "number");
      assert.deepEqual(outcome(() => Ledger.read(dir)), expected, `byte ${at}`);
    }
  });

  test("next to a writer gives a complete ledger, although the head moves on", () => {
    const dir = large();
    const writer = Ledger.open(dir, options);
    const steps = readLedger(dir, "r");
    steps.next();
    writer.append([glossary("in the meantime")]);
    assert.equal(finish(steps).events.length, 1800);
    writer.close();
  });
});
