// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { appendFileSync, fsyncSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { LedgerEvent, NewEvent } from "@keraia/schema";
import { GENESIS, Ledger, LedgerError, type LedgerErrorCode, type LedgerIo, type Projection, hashJson, jcs, readChain, sha256 } from "../../src/core/index.ts";
import { fakeRuntime, tempDir } from "../support/env.ts";
import { KERNEL, glossary, handleData } from "../support/events.ts";
import { Random, forAll } from "../support/random.ts";

const init: NewEvent = { type: "project.initialized", actor: KERNEL, data: { kind: "project", name: "test", format: "keraia/ledger@1" } };
const EVENTS = "events.jsonl";
const HEAD = "head";

const refuses = (code: LedgerErrorCode, action: () => unknown, message?: string) =>
  assert.throws(action, (error: unknown) => error instanceof LedgerError && error.code === code, message);

/** A closed ledger with `count` events after the first one. */
function sample(count: number, dir = tempDir()): string {
  const ledger = Ledger.create(dir, [init], { runtime: fakeRuntime() });
  for (let i = 0; i < count; i++) ledger.append([i % 2 ? glossary(`term-${i} é😀`) : { type: "handle.issued", actor: KERNEL, session: "01JE0000000000000000000009", data: handleData(`e:${String(i).padStart(5, "0")}`) }]);
  ledger.close();
  return dir;
}
const linesOf = (dir: string) => readFileSync(join(dir, EVENTS), "utf8").split("\n").slice(0, -1);
const store = (dir: string, lines: string[]) => writeFileSync(join(dir, EVENTS), lines.map((line) => `${line}\n`).join(""));

describe("the chain", () => {
  test("each line is the JCS of an event whose hash covers everything else", () => {
    const lines = linesOf(sample(5));
    let prev: string = sha256("keraia:ledger:v1");
    assert.equal(prev, GENESIS);
    for (const [seq, line] of lines.entries()) {
      const { hash, ...body } = JSON.parse(line) as LedgerEvent;
      assert.equal(jcs({ ...body, hash }), line);
      assert.equal(hash, hashJson(body));
      assert.equal(body.prev, prev);
      assert.equal(body.seq, seq);
      prev = hash;
    }
    assert.equal(lines.length, 6);
  });

  test("the same commands with the same clock and randomness give the same bytes", () => {
    assert.deepEqual(linesOf(sample(4)), linesOf(sample(4)));
  });

  test("reopening continues the chain", () => {
    const dir = sample(2);
    const ledger = Ledger.open(dir, { runtime: fakeRuntime(2) });
    const [event] = ledger.append([glossary("x")]);
    assert.equal(event!.seq, 3);
    assert.equal(event!.prev, ledger.events[2]!.hash);
    assert.deepEqual(ledger.head, { seq: 3, hash: event!.hash });
    ledger.close();
    assert.equal(Ledger.read(dir).length, 4);
  });

  test("an invalid event leaves the ledger as it was, and so does its whole batch", () => {
    const dir = sample(1);
    const ledger = Ledger.open(dir, { runtime: fakeRuntime() });
    const before = readFileSync(join(dir, EVENTS));
    const bad = [
      { ...glossary("x"), data: { added: ["x"] } },
      { ...glossary("x"), type: "nope" },
      { ...glossary("x"), note: "extra" },
      { ...glossary("x"), session: undefined },
      { ...glossary("x"), data: { added: ["\ud800"], removed: [] } },
    ] as unknown as NewEvent[];
    for (const event of bad) assert.throws(() => ledger.append([glossary("good"), event]));
    assert.deepEqual(readFileSync(join(dir, EVENTS)), before);
    assert.equal(ledger.events.length, 2);
    assert.equal(ledger.append([glossary("still works")])[0]!.seq, 2);
    ledger.close();
  });

  test("a recorded event is independent of the caller's object and cannot be changed", () => {
    const ledger = Ledger.open(sample(0), { runtime: fakeRuntime() });
    const command = glossary("original");
    const [event] = ledger.append([command]) as [LedgerEvent<"glossary.updated">];
    command.data.added[0] = "changed";
    assert.equal(event.data.added[0], "original");
    assert.throws(() => { event.data.added[0] = "changed"; }, TypeError);
    ledger.close();
    const loaded = readChain(new TextEncoder().encode(ledger.events.map((item) => `${jcs(item)}\n`).join("")));
    assert.throws(() => { (loaded[1] as LedgerEvent<"glossary.updated">).data.added.push("x"); }, TypeError, "neither can one that was loaded");
  });
});

describe("tampering: load refuses", () => {
  test("any changed byte", () => {
    const dir = sample(4);
    const original = readFileSync(join(dir, EVENTS));
    const random = new Random(11);
    for (let i = 0; i < original.length; i++) {
      const bytes = Buffer.from(original);
      bytes[i] = bytes[i]! ^ random.int(1, 255);
      writeFileSync(join(dir, EVENTS), bytes);
      assert.throws(() => Ledger.read(dir), LedgerError, `byte ${i}`);
    }
  });

  test("any dropped, duplicated or swapped line, the last one included", () => {
    const dir = sample(6);
    const lines = linesOf(dir);
    const attack = (changed: string[], what: string) => {
      store(dir, changed);
      assert.throws(() => Ledger.read(dir), LedgerError, what);
    };
    for (let i = 0; i < lines.length; i++) {
      attack(lines.toSpliced(i, 1), `drop ${i}`);
      attack(lines.toSpliced(i, 0, lines[i]!), `duplicate ${i}`);
      attack(lines.slice(0, i), `keep only the first ${i}`);
      for (let j = i + 1; j < lines.length; j++) attack(lines.with(i, lines[j]!).with(j, lines[i]!), `swap ${i} and ${j}`);
    }
    store(dir, lines);
    assert.equal(Ledger.read(dir).length, 7);
  });

  test("property: random splices and insertions of bytes", () => {
    const dir = sample(5);
    const original = readFileSync(join(dir, EVENTS));
    forAll(300, (random) => {
      const at = random.int(0, original.length - 1);
      const cut = random.int(0, 40);
      const changed = Buffer.concat([original.subarray(0, at), random.bytes(random.int(0, 20)), original.subarray(at + cut)]);
      if (changed.equals(original)) return;
      writeFileSync(join(dir, EVENTS), changed);
      assert.throws(() => Ledger.read(dir), LedgerError);
    });
  });

  test("a rewritten line even when its own hash is recomputed", () => {
    const dir = sample(3);
    const lines = linesOf(dir);
    const { hash: _, ...body } = JSON.parse(lines[2]!) as LedgerEvent<"glossary.updated">;
    body.data.added = ["forged"];
    store(dir, lines.with(2, jcs({ ...body, hash: hashJson(body) })));
    refuses("corrupt", () => Ledger.read(dir));
  });

  test("a chain with correct hashes whose events are not valid or not numbered from zero", () => {
    const events = linesOf(sample(3)).map((line) => JSON.parse(line) as LedgerEvent);
    /** Recomputes `prev` and `hash` of every event, as a forger would. */
    const rechain = (items: LedgerEvent[]) => {
      let prev = GENESIS;
      return new TextEncoder().encode(items.map(({ hash: _, ...item }) => {
        const body = { ...item, prev };
        prev = hashJson(body);
        return `${jcs({ ...body, hash: prev })}\n`;
      }).join(""));
    };
    assert.equal(readChain(rechain(events)).length, 4);
    refuses("corrupt", () => readChain(rechain(events.slice(1))), "seq starts at 1");
    refuses("corrupt", () => readChain(rechain(events.with(2, { ...events[2]!, seq: 7 } as LedgerEvent))), "seq jumps");
    refuses("corrupt", () => readChain(rechain(events.with(2, { ...events[2]!, data: { added: ["x"] } } as unknown as LedgerEvent))), "invalid payload");
    refuses("corrupt", () => readChain(rechain(events.with(2, { ...events[2]!, type: "claim.verified" } as unknown as LedgerEvent))), "unknown type");
  });

  test("a complete, valid ledger that is not the one the head file describes", () => {
    const dir = sample(3);
    const other = Ledger.create(tempDir(), [init], { runtime: fakeRuntime(99) });
    for (let i = 0; i < 5; i++) other.append([glossary(`other-${i}`)]);
    other.close();
    writeFileSync(join(dir, EVENTS), other.events.map((event) => `${jcs(event)}\n`).join(""));
    refuses("head_mismatch", () => Ledger.read(dir));
  });

  test("a non-canonical but equivalent line, an unknown event type, a BOM, an empty file", () => {
    const dir = sample(1);
    const lines = linesOf(dir);
    store(dir, [lines[0]!.replace('":"', '": "'), lines[1]!]);
    refuses("corrupt", () => Ledger.read(dir));
    store(dir, [`\ufeff${lines[0]}`, lines[1]!]);
    refuses("corrupt", () => Ledger.read(dir));
    store(dir, []);
    refuses("corrupt", () => Ledger.read(dir));
  });

  test("a missing or unreadable head file: the end of the ledger could not be confirmed", () => {
    const dir = sample(1);
    const head = readFileSync(join(dir, HEAD));
    rmSync(join(dir, HEAD));
    refuses("head_mismatch", () => Ledger.read(dir));
    writeFileSync(join(dir, HEAD), "garbage");
    refuses("head_mismatch", () => Ledger.read(dir));
    writeFileSync(join(dir, HEAD), head);
    assert.equal(Ledger.read(dir).length, 2);
  });

  test("a head file that lags behind is normal after a crash", () => {
    const dir = sample(2);
    const head = readFileSync(join(dir, HEAD));
    const ledger = Ledger.open(dir, { runtime: fakeRuntime(3) });
    ledger.append([glossary("after the head was written")]);
    ledger.close();
    writeFileSync(join(dir, HEAD), head);
    assert.equal(Ledger.read(dir).length, 4);
  });
});

describe("recovery", () => {
  test("cuts a torn last line, records what was cut, and nothing else", () => {
    const dir = sample(2);
    const torn = Buffer.from(linesOf(dir)[1]!.slice(0, 57));
    appendFileSync(join(dir, EVENTS), torn);
    refuses("torn", () => Ledger.read(dir));
    refuses("torn", () => Ledger.open(dir));
    const ledger = Ledger.recover(dir, { runtime: fakeRuntime(5) });
    const last = ledger.events.at(-1) as LedgerEvent<"ledger.recovered">;
    assert.equal(last.type, "ledger.recovered");
    assert.deepEqual(last.data, { removedBytes: 57, removedSha256: sha256(torn) });
    ledger.close();
    assert.equal(Ledger.read(dir).length, 4);
  });

  test("works for tails longer and shorter than the record that replaces them", () => {
    for (const size of [1, 5000]) {
      const dir = sample(1);
      appendFileSync(join(dir, EVENTS), Buffer.alloc(size));
      Ledger.recover(dir, { runtime: fakeRuntime(5) }).close();
      assert.equal(Ledger.read(dir).length, 3);
    }
  });

  test("a crash in the middle of recovery leaves a file that can be recovered again", () => {
    const dir = sample(1);
    appendFileSync(join(dir, EVENTS), Buffer.alloc(5000));
    const io: LedgerIo = { write: (fd, bytes, position) => { writeSync(fd, bytes, 0, bytes.length, position); }, sync: () => { throw new Error("power loss"); }, truncate: () => { throw new Error("power loss"); } };
    assert.throws(() => Ledger.recover(dir, { runtime: fakeRuntime(5), io }), /power loss/);
    refuses("torn", () => Ledger.read(dir));
    const ledger = Ledger.recover(dir, { runtime: fakeRuntime(6) });
    assert.deepEqual(ledger.events.slice(2).map((event) => event.type), ["ledger.recovered", "ledger.recovered"]);
    ledger.close();
  });

  test("refuses a healthy ledger, and damage anywhere but in the tail", () => {
    const dir = sample(2);
    refuses("nothing_to_recover", () => Ledger.recover(dir));
    const lines = linesOf(dir);
    store(dir, lines.with(1, lines[1]!.replace('"seq":1', '"seq":7')));
    appendFileSync(join(dir, EVENTS), "torn");
    refuses("corrupt", () => Ledger.recover(dir));
    store(dir, lines.slice(0, 2));
    appendFileSync(join(dir, EVENTS), "torn");
    refuses("truncated", () => Ledger.recover(dir), "a cut that removed a complete event is not a torn write");
  });
});

describe("durability", () => {
  test("nothing is visible before fsync returns", () => {
    const dir = sample(0);
    const log: string[] = [];
    let ledger: Ledger;
    const io: LedgerIo = {
      write: (fd, bytes, position) => { log.push(`write with ${ledger.events.length} visible`); writeSync(fd, bytes, 0, bytes.length, position); },
      sync: (fd) => { log.push(`sync with ${ledger.events.length} visible`); fsyncSync(fd); },
      truncate: () => assert.fail("append never truncates"),
    };
    ledger = Ledger.open(dir, { runtime: fakeRuntime(), io });
    ledger.append([glossary("a"), glossary("b")]);
    assert.deepEqual(log, ["write with 1 visible", "sync with 1 visible"]);
    assert.equal(ledger.events.length, 3);
    ledger.close();
  });

  test("after a failed write or fsync the ledger accepts nothing more", () => {
    for (const failing of ["write", "sync"] as const) {
      const dir = sample(0);
      let armed = true;
      const guard = () => { if (armed) throw new Error("ENOSPC"); };
      const io: LedgerIo = {
        write: (fd, bytes, position) => { writeSync(fd, bytes, 0, failing === "write" ? 20 : bytes.length, position); if (failing === "write") guard(); },
        sync: (fd) => { if (failing === "sync") guard(); fsyncSync(fd); },
        truncate: () => assert.fail(),
      };
      const ledger = Ledger.open(dir, { runtime: fakeRuntime(), io });
      refuses("write_failed", () => ledger.append([glossary("a")]));
      assert.equal(ledger.events.length, 1, "the event was not durable, so nobody may see it");
      armed = false;
      refuses("write_failed", () => ledger.append([glossary("b")]));
      ledger.close();
    }
  });

  test("a write by somebody else is noticed before the next append", () => {
    const dir = sample(1);
    const ledger = Ledger.open(dir, { runtime: fakeRuntime() });
    appendFileSync(join(dir, EVENTS), "{}\n");
    refuses("foreign_write", () => ledger.append([glossary("a")]));
    ledger.close();
  });

  test("a closed ledger refuses to append", () => {
    const ledger = Ledger.open(sample(0));
    ledger.close();
    refuses("closed", () => ledger.append([glossary("a")]));
  });
});

describe("projections", () => {
  const terms: Projection<{ added: string[]; calls: number }> = {
    init: () => ({ added: [], calls: 0 }),
    on: { "glossary.updated": (state, event) => { state.added.push(...event.data.added); state.calls++; } },
  };

  test("follow the ledger and fold every event once", () => {
    const ledger = Ledger.open(sample(0), { runtime: fakeRuntime() });
    assert.deepEqual(ledger.project(terms), { added: [], calls: 0 });
    ledger.append([glossary("a"), glossary("b")]);
    assert.deepEqual(ledger.project(terms), { added: ["a", "b"], calls: 2 });
    ledger.append([glossary("c")]);
    assert.deepEqual(ledger.project(terms), { added: ["a", "b", "c"], calls: 3 });
    assert.deepEqual(ledger.project(terms).calls, 3);
    ledger.close();
  });

  test("a handler that throws does not leave a half-updated state", () => {
    const ledger = Ledger.open(sample(0), { runtime: fakeRuntime() });
    let broken = true;
    const flaky: Projection<string[]> = { init: () => [], on: { "glossary.updated": (state, event) => { state.push(event.data.added[0]!); if (broken && event.data.added[0] === "b") throw new Error("bug"); } } };
    ledger.append([glossary("a")]);
    ledger.project(flaky);
    ledger.append([glossary("b")]);
    assert.throws(() => ledger.project(flaky), /bug/);
    broken = false;
    assert.deepEqual(ledger.project(flaky), ["a", "b"]);
    ledger.close();
  });
});

describe("chains with redacted events (bundles)", () => {
  const chain = () => linesOf(sample(4)).map((line) => JSON.parse(line) as LedgerEvent);
  const encode = (items: unknown[]) => new TextEncoder().encode(items.map((item) => `${jcs(item)}\n`).join(""));
  const redact = ({ seq, prev, hash }: LedgerEvent) => ({ seq, prev, hash, redacted: true });

  test("hold through the stubs, but only where stubs are allowed", () => {
    const events = chain();
    const bytes = encode(events.map((event, i) => (i === 1 || i === 2 ? redact(event) : event)));
    assert.equal(readChain(bytes, { allowRedacted: true }).length, 5);
    refuses("corrupt", () => readChain(bytes));
  });

  test("break when a stub is altered or an event next to it changes", () => {
    const events = chain();
    refuses("corrupt", () => readChain(encode([events[0], { ...redact(events[1]!), hash: GENESIS }, events[2], events[3], events[4]]), { allowRedacted: true }));
    refuses("corrupt", () => readChain(encode([events[0], redact(events[1]!), events[3], events[4]]), { allowRedacted: true }));
  });
});
