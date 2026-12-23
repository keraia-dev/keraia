// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { LedgerEvent, RedactedEvent, Sha256 } from "@keraia/schema";
import { type CommandId, GENESIS, Ledger, LedgerError, type LedgerErrorCode, jcs, readChain, redactEvent, sha256 } from "../../src/core/index.ts";
import { fakeRuntime, tempDir } from "../support/env.ts";
import { glossary, hashOf, linkOf } from "../support/events.ts";
import { forAll } from "../support/random.ts";

const command = (n: number): CommandId => ({ key: `command-${String(n).padStart(12, "0")}`, fingerprint: `hmac-sha256:${String(n).padStart(64, "0")}` });
const terms = (count: number, name = "t") => Array.from({ length: count }, (_, i) => glossary(`${name}${i}`));
const refuses = (code: LedgerErrorCode, action: () => unknown, message?: string) =>
  assert.throws(action, (error: unknown) => error instanceof LedgerError && error.code === code, message);
const encode = (items: readonly unknown[]) => new TextEncoder().encode(items.map((item) => `${jcs(item)}\n`).join(""));

describe("a command", () => {
  test("marks every event of its batch, and is found again after a restart", () => {
    const dir = tempDir();
    const first = Ledger.create(dir, [glossary("a")], { runtime: fakeRuntime() });
    const written = first.append(terms(3), command(1));
    assert.deepEqual(written.map((event) => event.command), [0, 1, 2].map((index) => ({ ...command(1), index, count: 3 })));
    first.append([glossary("no command")]);
    first.close();
    const ledger = Ledger.open(dir, { runtime: fakeRuntime(2) });
    assert.deepEqual(ledger.eventsOf(command(1).key), written);
    assert.equal(ledger.eventsOf(command(2).key), undefined);
    assert.equal(ledger.events[4]!.command, undefined);
    ledger.close();
  });

  test("counts once: a known key is refused, before and after a restart", () => {
    const dir = tempDir();
    const first = Ledger.create(dir, [glossary("a")], { runtime: fakeRuntime() });
    first.append(terms(2), command(1));
    refuses("command_exists", () => first.append([glossary("again")], command(1)));
    refuses("command_exists", () => first.append([glossary("again")], { ...command(2), key: command(1).key }));
    first.close();
    const ledger = Ledger.open(dir, { runtime: fakeRuntime(2) });
    refuses("command_exists", () => ledger.append([glossary("again")], command(1)));
    assert.equal(ledger.events.length, 3);
    ledger.close();
  });

  test("that is refused or records nothing does not use up its key", () => {
    const ledger = Ledger.create(tempDir(), [glossary("a")], { runtime: fakeRuntime() });
    assert.throws(() => ledger.append([glossary("b"), { ...glossary("c"), data: {} } as never], command(1)));
    assert.deepEqual(ledger.append([], command(1)), []);
    assert.equal(ledger.eventsOf(command(1).key), undefined);
    assert.equal(ledger.append(terms(2), command(1)).length, 2);
    ledger.close();
  });

  test("is only what the caller says now: a recorded event that is appended again leaves its old command behind", () => {
    const ledger = Ledger.create(tempDir(), [glossary("a")], { runtime: fakeRuntime() });
    const [recorded] = ledger.append(terms(2), command(1));
    const [again] = ledger.append([recorded!]);
    assert.equal(again!.command, undefined);
    assert.equal(again!.seq, 3);
    assert.deepEqual(ledger.append([recorded!], command(2))[0]!.command, { ...command(2), index: 0, count: 1 });
    ledger.close();
  });

  test("needs a keyed fingerprint: a plain hash of the request could be guessed", () => {
    const ledger = Ledger.create(tempDir(), [glossary("a")], { runtime: fakeRuntime() });
    assert.throws(() => ledger.append([glossary("b")], { ...command(1), fingerprint: sha256("body") as never }));
    ledger.close();
  });
});

describe("a command that was cut off", () => {
  test("property: after a cut at any byte it is there as a whole or not at all", () => {
    forAll(12, (random) => {
      const dir = tempDir();
      const ledger = Ledger.create(dir, [glossary("a")], { runtime: fakeRuntime() });
      const size = () => readFileSync(join(dir, "events.jsonl")).length;
      // States at rest: the length of the file, the number of events, and the head that was written.
      const rest = [{ bytes: size(), events: 1, head: readFileSync(join(dir, "head")) }];
      for (let n = 1; n <= 3; n++) {
        ledger.append(terms(random.int(1, 4), `${n}-`), command(n));
        rest.push({ bytes: size(), events: ledger.events.length, head: readFileSync(join(dir, "head")) });
      }
      ledger.close();
      const bytes = readFileSync(join(dir, "events.jsonl"));
      const lineEnds = [...bytes.keys()].filter((i) => bytes[i] === 0x0a).map((i) => i + 1).filter((end) => end >= rest[0]!.bytes);
      for (const cut of new Set([...lineEnds, ...Array.from({ length: 20 }, () => random.int(rest[0]!.bytes, bytes.length))])) {
        const before = rest.findLast((state) => state.bytes <= cut)!;
        writeFileSync(join(dir, "events.jsonl"), bytes.subarray(0, cut));
        writeFileSync(join(dir, "head"), before.head);
        if (cut === before.bytes) {
          assert.equal(Ledger.read(dir).length, before.events);
          continue;
        }
        refuses("torn", () => Ledger.read(dir), `cut at ${cut}`);
        refuses("torn", () => Ledger.open(dir));
        const recovered = Ledger.recover(dir, { runtime: fakeRuntime(5) });
        const tail = bytes.subarray(before.bytes, cut);
        assert.deepEqual(recovered.events.slice(0, -1).map((event) => event.hash), ledger.events.slice(0, before.events).map((event) => event.hash));
        assert.deepEqual((recovered.events.at(-1) as LedgerEvent<"ledger.recovered">).data, { removedBytes: tail.length, removedSha256: sha256(tail) });
        // The client got no answer and sends the command again; it runs as if for the first time.
        const next = rest.indexOf(before) + 1;
        assert.equal(recovered.eventsOf(command(next).key), undefined);
        recovered.append(terms(2), command(next));
        recovered.close();
        assert.equal(Ledger.read(dir).length, before.events + 3);
      }
    });
  });

  test("is not removed quietly if it had been acknowledged", () => {
    const dir = tempDir();
    const ledger = Ledger.create(dir, [glossary("a")], { runtime: fakeRuntime() });
    ledger.append(terms(3), command(1));
    ledger.close();
    const lines = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n").slice(0, 3);
    writeFileSync(join(dir, "events.jsonl"), `${lines.join("\n")}\n`);
    refuses("torn", () => Ledger.open(dir));
    refuses("truncated", () => Ledger.recover(dir));
    const recovered = Ledger.recover(dir, { runtime: fakeRuntime(5), acceptLostEventsBy: { kind: "human", username: "reviewer" } });
    const { data } = recovered.events.at(-1) as LedgerEvent<"ledger.recovered">;
    assert.deepEqual(data.lost, { from: 1, head: { seq: 3, hash: ledger.head.hash } });
    assert.equal(data.removedBytes, Buffer.byteLength(`${lines[1]}\n${lines[2]}\n`), "what was left of the command goes too");
    recovered.close();
  });

  test("in the middle of a ledger is damage that no recovery accepts", () => {
    const ledger = Ledger.create(tempDir(), [glossary("a")], { runtime: fakeRuntime() });
    const batch = ledger.append(terms(3), command(1));
    ledger.append(terms(2), command(2));
    ledger.close();
    const all = [...ledger.events];
    const wrong: [string, LedgerEvent[]][] = [
      ["an event is missing", all.toSpliced(2, 1)],
      ["the first event is missing", all.toSpliced(1, 1)],
      ["the rest is missing", all.toSpliced(2, 2)],
      ["another event in between", all.toSpliced(2, 0, all[0]!)],
      ["two events swapped", all.with(1, batch[1]!).with(2, batch[0]!)],
      ["another count", all.with(2, { ...batch[1]!, command: { ...batch[1]!.command!, count: 4 } })],
      ["another key", all.with(2, { ...batch[1]!, command: { ...batch[1]!.command!, key: command(9).key } })],
      ["another fingerprint", all.with(2, { ...batch[1]!, command: { ...batch[1]!.command!, fingerprint: command(9).fingerprint } })],
      ["an index beyond the count", all.with(5, { ...all[5]!, command: { ...all[5]!.command!, index: 5 } })],
      // The numbers of the last event still say where its command began and ended, but the event itself lies behind that end.
      ["an event behind the end of its own command", [all[0]!, ...[0, 1].map((index) => ({ ...batch[index]!, command: { ...command(1), index, count: 1 } }))]],
    ];
    readChain(relinked(all));
    for (const [name, events] of wrong) refuses("corrupt", () => readChain(relinked(events)), name);
  });

  test("a used key cannot appear twice in a loaded ledger", () => {
    const dir = tempDir();
    const ledger = Ledger.create(dir, [glossary("a")], { runtime: fakeRuntime() });
    ledger.append([glossary("b")], command(1));
    ledger.append([glossary("c")], command(2));
    ledger.close();
    const twice = ledger.events.with(2, { ...ledger.events[2]!, command: ledger.events[1]!.command! });
    const bytes = relinked(twice);
    writeFileSync(join(dir, "events.jsonl"), bytes);
    writeFileSync(join(dir, "head"), jcs({ seq: 2, hash: readChain(bytes)[2]!.hash }));
    refuses("corrupt", () => Ledger.open(dir));
    assert.equal(Ledger.read(dir).length, 3);
  });
});

test("a bundle may redact any part of a command, but the visible part must fit", () => {
  const ledger = Ledger.create(tempDir(), [glossary("a")], { runtime: fakeRuntime() });
  ledger.append(terms(3), command(1));
  ledger.append(terms(2), command(2));
  ledger.append([glossary("z")]);
  ledger.close();
  const events = ledger.events;
  for (let mask = 0; mask < 2 ** events.length; mask++) {
    const items = events.map((event, i) => (mask & (1 << i) ? redactEvent(event) : event));
    assert.equal(readChain(encode(items), { allowRedacted: true }).length, events.length, `mask ${mask}`);
  }
  // Event 3 says it is the third of its command, so its command cannot begin after event 1.
  const late = events.map((event, i) => (i === 3 ? { ...event, command: { ...event.command!, index: 3, count: 4 } } : i === 2 ? redactEvent(event) : event));
  refuses("corrupt", () => readChain(relinked(late), { allowRedacted: true }));
  // And event 3 cannot be the second event of a command that has only one.
  const beyond = events.map((event, i) => (i === 3 ? { ...event, command: { ...event.command!, index: 1, count: 1 } } : i === 1 || i === 2 ? redactEvent(event) : event));
  refuses("corrupt", () => readChain(relinked(beyond), { allowRedacted: true }));
});

/** The same events with positions and hashes recomputed: a chain that is right in everything but the commands. */
function relinked(items: readonly (LedgerEvent | RedactedEvent)[]): Uint8Array {
  let prev: Sha256 = GENESIS;
  return encode(items.map((item, seq) => {
    const linked = { ...item, seq, prev };
    prev = "redacted" in linked ? linkOf(linked) : hashOf(linked);
    return { ...linked, hash: prev };
  }));
}
