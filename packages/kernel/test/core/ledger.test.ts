// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, fstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { LedgerEvent, NewEvent } from "@keraia/schema";
import { GENESIS, Ledger, LedgerError, type LedgerErrorCode, type LedgerIo, type Projection, jcs, readChain, sha256 } from "../../src/core/index.ts";
import { fakeRuntime, tempDir } from "../support/env.ts";
import { KERNEL, glossary, handleData, hashOf } from "../support/events.ts";
import { initProject } from "../../src/project/index.ts";
import { openProject } from "../support/project.ts";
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
      const event = JSON.parse(line) as LedgerEvent;
      assert.equal(jcs(event), line);
      assert.equal(event.hash, hashOf(event));
      assert.equal(event.prev, prev);
      assert.equal(event.seq, seq);
      assert.ok(!("body" in event), "readers derive the body hash; a stored copy could be trusted by mistake");
      prev = event.hash;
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

  test("bytes that are not UTF-8, even where a lenient decoder would read the recorded text", () => {
    const dir = tempDir();
    Ledger.create(dir, [glossary("a \ufffd b")], { runtime: fakeRuntime() }).close();
    const bytes = readFileSync(join(dir, EVENTS));
    const at = bytes.indexOf("\ufffd");
    assert.ok(at > 0);
    writeFileSync(join(dir, EVENTS), Buffer.concat([bytes.subarray(0, at), Buffer.from([0xff]), bytes.subarray(at + 3)]));
    refuses("corrupt", () => Ledger.read(dir));
  });

  test("a rewritten line even when its own hash is recomputed", () => {
    const dir = sample(3);
    const lines = linesOf(dir);
    const event = JSON.parse(lines[2]!) as LedgerEvent<"glossary.updated">;
    event.data.added = ["forged"];
    store(dir, lines.with(2, jcs({ ...event, hash: hashOf(event) })));
    refuses("corrupt", () => Ledger.read(dir));
  });

  test("a chain with correct hashes whose events are not valid or not numbered from zero", () => {
    const events = linesOf(sample(3)).map((line) => JSON.parse(line) as LedgerEvent);
    /** Recomputes `prev` and `hash` of every event, as a forger would. */
    const rechain = (items: LedgerEvent[]) => {
      let prev = GENESIS;
      return new TextEncoder().encode(items.map((item) => {
        const linked = { ...item, prev };
        prev = hashOf(linked);
        return `${jcs({ ...linked, hash: prev })}\n`;
      }).join(""));
    };
    assert.equal(readChain(rechain(events)).length, 4);
    refuses("corrupt", () => readChain(rechain(events.slice(1))), "seq starts at 1");
    refuses("corrupt", () => readChain(rechain(events.with(2, { ...events[2]!, seq: 7 } as LedgerEvent))), "seq jumps");
    refuses("too_new", () => readChain(rechain(events.with(2, { ...events[2]!, data: { added: ["x"] } } as unknown as LedgerEvent))), "nothing is damaged, so no backup would help");
    refuses("too_new", () => readChain(rechain(events.with(2, { ...events[2]!, type: "claim.verified" } as unknown as LedgerEvent))), "unknown type");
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

  test("a crash in the middle of recovery leaves the ledger as it was", () => {
    const dir = sample(1);
    appendFileSync(join(dir, EVENTS), Buffer.alloc(5000));
    const before = readFileSync(join(dir, EVENTS));
    const runtime = { ...fakeRuntime(5), sync: () => { throw new Error("power loss"); } };
    assert.throws(() => Ledger.recover(dir, { runtime }), /power loss/);
    assert.deepEqual(readFileSync(join(dir, EVENTS)), before);
    const ledger = Ledger.recover(dir, { runtime: fakeRuntime(6) });
    assert.equal((ledger.events.at(-1) as LedgerEvent<"ledger.recovered">).data.removedBytes, 5000);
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

describe("a ledger that lost acknowledged events", () => {
  const person = { kind: "human", username: "reviewer" } as const;

  /** Cuts `count` complete events off the end, as a drive does that lost its cache, and returns the head they had. */
  function lose(dir: string, count: number, tail = ""): LedgerEvent {
    const lines = linesOf(dir);
    store(dir, lines.slice(0, lines.length - count));
    appendFileSync(join(dir, EVENTS), tail);
    return JSON.parse(lines.at(-1)!) as LedgerEvent;
  }

  test("is refused by open, by read and by an ordinary recovery, and stays as it is", () => {
    for (const tail of ["", "torn"]) {
      const dir = sample(4);
      lose(dir, 2, tail);
      const before = readFileSync(join(dir, EVENTS));
      refuses(tail ? "torn" : "truncated", () => Ledger.open(dir));
      refuses(tail ? "torn" : "truncated", () => Ledger.read(dir));
      refuses("truncated", () => Ledger.recover(dir));
      refuses("truncated", () => Ledger.recover(dir, { runtime: fakeRuntime(5) }));
      assert.deepEqual(readFileSync(join(dir, EVENTS)), before);
    }
  });

  test("is accepted when a person says so, and shows the lost range, the old head and the person", () => {
    for (const tail of ["", "torn"]) {
      const dir = sample(4);
      const old = lose(dir, 2, tail);
      const ledger = Ledger.recover(dir, { runtime: fakeRuntime(5), acceptLostEventsBy: person });
      const record = ledger.events.at(-1) as LedgerEvent<"ledger.recovered">;
      assert.equal(record.seq, 3, "the first lost position is where the record stands");
      assert.deepEqual(record.actor, person);
      assert.deepEqual(record.data, { removedBytes: tail.length, removedSha256: sha256(tail), lost: { from: 3, head: { seq: 4, hash: old.hash } } });
      ledger.append([glossary("life goes on")]);
      ledger.close();
      assert.equal(Ledger.read(dir).length, 5);
      Ledger.open(dir).close();
    }
  });

  test("the permission changes nothing where nothing was lost", () => {
    const healthy = sample(2);
    refuses("nothing_to_recover", () => Ledger.recover(healthy, { acceptLostEventsBy: person }));
    const torn = sample(2);
    appendFileSync(join(torn, EVENTS), "torn");
    const ledger = Ledger.recover(torn, { acceptLostEventsBy: person });
    const record = ledger.events.at(-1) as LedgerEvent<"ledger.recovered">;
    assert.equal(record.actor.kind, "kernel");
    assert.ok(!("lost" in record.data));
    ledger.close();
  });

  test("the permission covers a missing end and no other damage", () => {
    const options = { acceptLostEventsBy: person };
    const dir = sample(4);
    const lines = linesOf(dir);
    store(dir, lines.slice(0, 3).with(1, lines[1]!.replace('"seq":1', '"seq":7')));
    refuses("corrupt", () => Ledger.recover(dir, options));
    store(dir, []);
    refuses("corrupt", () => Ledger.recover(dir, options), "without event 0 there is no project");
    store(dir, lines.slice(0, 3));
    writeFileSync(join(dir, HEAD), "garbage");
    refuses("head_mismatch", () => Ledger.recover(dir, options), "without the old head the loss could not be recorded");
    const other = sample(4);
    writeFileSync(join(other, HEAD), JSON.stringify({ seq: 2, hash: GENESIS }));
    refuses("head_mismatch", () => Ledger.recover(other, options), "a different history is not a shorter one");
  });

  test("START-09 killed before the head was updated: the ledger already names the person and the loss, so it opens, and nobody is asked twice", () => {
    for (const lost of [1, 2, 3]) {
      const dir = sample(4);
      const oldHead = readFileSync(join(dir, HEAD));
      lose(dir, lost);
      Ledger.recover(dir, { runtime: fakeRuntime(5), acceptLostEventsBy: person }).close();
      const [head, recovered] = [readFileSync(join(dir, HEAD)), readFileSync(join(dir, EVENTS))];
      writeFileSync(join(dir, HEAD), oldHead);
      refuses("nothing_to_recover", () => Ledger.recover(dir, { acceptLostEventsBy: person }), `${lost} lost`);
      assert.equal(Ledger.read(dir).length, 6 - lost);
      Ledger.open(dir).close();
      assert.deepEqual([readFileSync(join(dir, HEAD)), readFileSync(join(dir, EVENTS))], [head, recovered], `${lost} lost`);
    }
  });

  test("the old head proves nothing any more once the ledger has gone on", () => {
    const dir = sample(4);
    const oldHead = readFileSync(join(dir, HEAD));
    lose(dir, 1);
    const ledger = Ledger.recover(dir, { runtime: fakeRuntime(5), acceptLostEventsBy: person });
    ledger.append([glossary("life goes on")]);
    ledger.close();
    writeFileSync(join(dir, HEAD), oldHead);
    refuses("head_mismatch", () => Ledger.open(dir), "a later end could be missing, and nothing would show it");
  });
});

describe("a ledger whose head file is lost", () => {
  const person = { kind: "human", username: "reviewer" } as const;
  const damages: [string, "missing" | "damaged", (path: string) => void][] = [
    ["missing", "missing", (path) => rmSync(path)],
    ["empty", "damaged", (path) => writeFileSync(path, "")],
    ["garbage", "damaged", (path) => writeFileSync(path, "garbage")],
    ["NUL bytes", "damaged", (path) => writeFileSync(path, Buffer.alloc(128))],
    ["no position", "damaged", (path) => writeFileSync(path, '{"seq":-1}')],
  ];

  test("is refused by open, by read and by a recovery without consent to exactly this", () => {
    for (const [name, , damage] of damages) {
      const dir = sample(3);
      damage(join(dir, HEAD));
      const before = readFileSync(join(dir, EVENTS));
      refuses("head_mismatch", () => Ledger.open(dir), name);
      refuses("head_mismatch", () => Ledger.read(dir), name);
      refuses("head_mismatch", () => Ledger.recover(dir), name);
      refuses("head_mismatch", () => Ledger.recover(dir, { acceptLostEventsBy: person }), "consent to lost events is not consent to an unproven end");
      assert.deepEqual(readFileSync(join(dir, EVENTS)), before);
    }
  });

  test("is accepted when a person says so, and shows the person and the guarantee that was lost", () => {
    for (const [name, state, damage] of damages) {
      for (const tail of ["", "torn"]) {
        const dir = sample(3);
        damage(join(dir, HEAD));
        appendFileSync(join(dir, EVENTS), tail);
        const ledger = Ledger.recover(dir, { runtime: fakeRuntime(5), acceptUnprovenEndBy: person });
        const record = ledger.events.at(-1) as LedgerEvent<"ledger.recovered">;
        assert.equal(record.seq, 4);
        assert.deepEqual(record.actor, person, name);
        assert.deepEqual(record.data, { removedBytes: tail.length, removedSha256: sha256(tail), unprovenEnd: { head: state } });
        ledger.append([glossary("life goes on")]);
        ledger.close();
        assert.equal(Ledger.read(dir).length, 6, "the head is back and protects the end again");
        store(dir, linesOf(dir).slice(0, -1));
        refuses("truncated", () => Ledger.read(dir));
      }
    }
  });

  test("is still verified in full: the consent covers no damaged line", () => {
    const dir = sample(3);
    rmSync(join(dir, HEAD));
    const lines = linesOf(dir);
    for (const broken of [lines.with(1, lines[1]!.replace('"seq":1', '"seq":7')), lines.toSpliced(1, 1), []]) {
      store(dir, broken);
      refuses("corrupt", () => Ledger.recover(dir, { acceptUnprovenEndBy: person }));
    }
  });

  test("the consent changes nothing where the head can be read", () => {
    const options = { acceptUnprovenEndBy: person };
    refuses("nothing_to_recover", () => Ledger.recover(sample(2), options));
    const torn = sample(2);
    appendFileSync(join(torn, EVENTS), "torn");
    const ledger = Ledger.recover(torn, options);
    const record = ledger.events.at(-1) as LedgerEvent<"ledger.recovered">;
    assert.equal(record.actor.kind, "kernel");
    assert.ok(!("unprovenEnd" in record.data));
    ledger.close();
    const shorter = sample(4);
    store(shorter, linesOf(shorter).slice(0, 3));
    refuses("truncated", () => Ledger.recover(shorter, options), "here the head proves that events are missing");
    const other = sample(4);
    writeFileSync(join(other, HEAD), JSON.stringify({ seq: 2, hash: GENESIS }));
    refuses("head_mismatch", () => Ledger.recover(other, options), "a head that contradicts the ledger is evidence, not damage");
    const unreadable = sample(2);
    rmSync(join(unreadable, HEAD));
    mkdirSync(join(unreadable, HEAD));
    refuses("head_mismatch", () => Ledger.recover(unreadable, options), "what cannot be read may still be intact");
  });

  test("a crash before the new head is written leads to another refusal", () => {
    const dir = sample(3);
    rmSync(join(dir, HEAD));
    Ledger.recover(dir, { runtime: fakeRuntime(5), acceptUnprovenEndBy: person }).close();
    rmSync(join(dir, HEAD));
    refuses("head_mismatch", () => Ledger.open(dir));
    Ledger.recover(dir, { runtime: fakeRuntime(6), acceptUnprovenEndBy: person }).close();
    assert.equal(Ledger.read(dir).filter((event) => event.type === "ledger.recovered").length, 2);
  });
});

describe("durability", () => {
  test("nothing is visible before the sync returns, also when a ledger is opened again", () => {
    const dir = sample(0);
    const log: string[] = [];
    let ledger: Ledger | undefined;
    const visible = () => ledger?.events.length ?? 0;
    const io: LedgerIo = { write: (fd, bytes, position) => { log.push(`write with ${visible()} visible`); writeSync(fd, bytes, 0, bytes.length, position); } };
    const runtime = { ...fakeRuntime(), sync: () => { log.push(`sync with ${visible()} visible`); } };
    // What a killed process wrote may still be only in the page cache, and so may the name of the file.
    ledger = Ledger.open(dir, { runtime, io });
    ledger.append([glossary("a"), glossary("b")]);
    const opened = log.indexOf("write with 1 visible");
    assert.ok(opened > 0);
    assert.deepEqual(new Set(log.slice(0, opened)), new Set(["sync with 0 visible"]));
    assert.deepEqual(log.slice(opened), ["write with 1 visible", "sync with 1 visible"]);
    assert.equal(ledger.events.length, 3);
    ledger.close();
  });

  test("after a failed write or fsync the ledger accepts nothing more", () => {
    for (const failing of ["write", "sync"] as const) {
      const dir = sample(0);
      let armed = false;
      const guard = (call: string) => { if (armed && call === failing) throw new Error("ENOSPC"); };
      const io: LedgerIo = { write: (fd, bytes, position) => { writeSync(fd, bytes, 0, failing === "write" ? 20 : bytes.length, position); guard("write"); } };
      const ledger = Ledger.open(dir, { runtime: { ...fakeRuntime(), sync: () => guard("sync") }, io });
      armed = true;
      refuses("write_failed", () => ledger.append([glossary("a")]));
      assert.equal(ledger.events.length, 1, "the event was not durable, so nobody may see it");
      armed = false;
      refuses("write_failed", () => ledger.append([glossary("b")]));
      ledger.close();
    }
  });

  test("events the head does not name are written again before anybody sees them, and then the head names them", () => {
    const dir = sample(1);
    const head = readFileSync(join(dir, HEAD));
    const ledger = Ledger.open(dir, { runtime: fakeRuntime(3) });
    ledger.append([glossary("é😀"), glossary("b")]);
    ledger.close();
    const bytes = readFileSync(join(dir, EVENTS));
    const behind = linesOf(dir).slice(2).map((line) => `${line}\n`).join("");
    // As it is after a failed sync: the lines are in the file, and nothing but a new write brings them to the disk.
    writeFileSync(join(dir, HEAD), head);
    const log: string[] = [];
    const io: LedgerIo = {
      write: (fd, written, position) => { log.push(`${position}: ${Buffer.from(written).toString()}`); writeSync(fd, written, 0, written.length, position); },
      head: (fd, written) => { log.push("head"); writeSync(fd, written, 0, written.length, 0); },
    };
    const places = new Map([[statSync(dir).ino, "folder"], [statSync(join(dir, EVENTS)).ino, "events"]]);
    /** Everything from the first touch of the events on; what the lock does before is its own matter. */
    const open = () => {
      log.length = 0;
      Ledger.open(dir, { runtime: { ...fakeRuntime(4), sync: (fd) => { log.push(`sync ${places.get(fstatSync(fd).ino) ?? "other"}`); } }, io }).close();
      return log.slice(log.findIndex((entry) => /^\d|events/.test(entry)));
    };
    assert.deepEqual(open(), [`${bytes.length - Buffer.byteLength(behind)}: ${behind}`, "sync events", "head", "sync folder"]);
    assert.deepEqual(readFileSync(join(dir, EVENTS)), bytes);
    assert.deepEqual(open(), ["sync events", "sync folder"], "the head names everything now");
  });

  test("a ledger whose last events cannot be written again is not opened", () => {
    const dir = sample(1);
    writeFileSync(join(dir, HEAD), `${JSON.stringify({ hash: JSON.parse(linesOf(dir)[0]!).hash, seq: 0 }).padEnd(127)}\n`);
    const before = readFileSync(join(dir, HEAD));
    assert.throws(() => Ledger.open(dir, { io: { write: () => { throw new Error("EIO"); } } }), /EIO/);
    assert.deepEqual(readFileSync(join(dir, HEAD)), before);
    Ledger.open(dir).close();
    assert.equal(JSON.parse(readFileSync(join(dir, HEAD), "utf8")).seq, 1);
  });

  test("a head that cannot be updated makes the append fail, although the events are durable", () => {
    const dir = sample(0);
    const ledger = Ledger.open(dir, { runtime: fakeRuntime(), io: { write: (fd, bytes, position) => { writeSync(fd, bytes, 0, bytes.length, position); }, head: () => { throw new Error("EIO"); } } });
    refuses("write_failed", () => ledger.append([glossary("a")]));
    assert.equal(ledger.events.length, 1);
    ledger.close();
    assert.equal(Ledger.read(dir).length, 2);
  });

  test("a ledger that cannot be synced is not opened, and its lock is given back", () => {
    const dir = sample(1);
    assert.throws(() => Ledger.open(dir, { runtime: { ...fakeRuntime(), sync: () => { throw new Error("EIO"); } } }), /EIO/);
    Ledger.open(dir).close();
  });

  test("everything the kernel makes durable goes through the sync function of the caller", () => {
    let synced = 0;
    const runtime = { ...fakeRuntime(), sync: () => { synced++; } };
    const during = (action: () => unknown) => { synced = 0; action(); return synced; };
    const root = tempDir();
    assert.ok(during(() => initProject(root, { name: "test", runtime })) > 0);
    const project = openProject(root, { config: { project: { name: "test" } }, policy: { schema: "keraia/policy@1" }, runtime });
    assert.equal(during(() => project.ledger.append([glossary("a")])), 1, "one sync per append");
    // The file, then its name in the directory; the directory itself is new.
    assert.ok(during(() => project.blobs.put("text", { class: "public" })) >= 2);
    assert.equal(during(() => project.blobs.put("text", { class: "public" })), 1, "a writer may have died before it synced the name");
    project.close();
    appendFileSync(join(root, ".keraia/ledger", EVENTS), "torn");
    assert.ok(during(() => Ledger.recover(join(root, ".keraia/ledger"), { runtime }).close()) >= 2);
  });

  test("a write by somebody else is noticed before the next append", () => {
    const dir = sample(1);
    const ledger = Ledger.open(dir, { runtime: fakeRuntime() });
    appendFileSync(join(dir, EVENTS), "{}\n");
    refuses("foreign_write", () => ledger.append([glossary("a")]));
    ledger.close();
  });

  const tampering: [string, (dir: string) => void][] = [
    ["a line was added", (dir) => appendFileSync(join(dir, EVENTS), "{}\n")],
    ["the end was cut", (dir) => truncateSync(join(dir, EVENTS), 100)],
    ["an equal copy was put in its place", (dir) => { copyFileSync(join(dir, EVENTS), join(dir, "copy")); renameSync(join(dir, "copy"), join(dir, EVENTS)); }],
    ["the file was deleted", (dir) => rmSync(join(dir, EVENTS))],
    ["the file was moved", (dir) => renameSync(join(dir, EVENTS), join(dir, "elsewhere"))],
  ];
  test("a file that is not the one at the path any more takes no event", () => {
    for (const [what, tamper] of tampering) {
      const dir = sample(1);
      let writes = 0;
      const ledger = Ledger.open(dir, { runtime: fakeRuntime(), io: { write: () => { writes++; } } });
      tamper(dir);
      refuses("foreign_write", () => ledger.append([glossary("a")]), what);
      assert.equal(writes, 0, what);
      ledger.close();
    }
  });

  test("an event is not confirmed if the file was changed during its write", () => {
    for (const [what, tamper] of tampering) {
      const dir = sample(1);
      let armed = false;
      const ledger = Ledger.open(dir, { runtime: { ...fakeRuntime(), sync: () => { if (armed) tamper(dir); } } });
      armed = true;
      refuses("write_failed", () => ledger.append([glossary("a")]), what);
      assert.equal(ledger.events.length, 2, what);
      ledger.close();
    }
  });

  test("an append above the limit is refused before the first byte, and the next one is accepted", () => {
    const dir = sample(0);
    const line = glossary("x".repeat(500));
    const size = readFileSync(join(dir, EVENTS)).length;
    const ledger = Ledger.open(dir, { runtime: fakeRuntime(), maxBytes: 1_700 });
    const command = (n: number) => ({ key: `command-number-${n}`, fingerprint: `hmac-sha256:${"0".repeat(64)}` as const });
    refuses("too_large", () => ledger.append([line, line], command(1)));
    assert.equal(readFileSync(join(dir, EVENTS)).length, size);
    assert.equal(ledger.append([line], command(1)).length, 1, "neither its events nor its key count");
    const written = readFileSync(join(dir, EVENTS)).length - size;
    ledger.close();
    const exact = Ledger.open(dir, { runtime: fakeRuntime(2), maxBytes: written });
    assert.equal(exact.append([line], command(2)).length, 1, "the limit itself is allowed");
    refuses("too_large", () => exact.append([glossary("x".repeat(501))], command(3)));
    exact.close();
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
