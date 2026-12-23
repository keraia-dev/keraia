// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { LedgerEvent } from "@keraia/schema";
import { bench, note, seqs, settle, upTo } from "./bench.ts";
import { seeded } from "./random.ts";

for (let seed = 1; seed <= 20; seed++) {
  test(`STREAM-02 whatever the order in which events are announced, every client gets the order of the ledger (seed ${seed})`, async () => {
    const random = seeded(seed);
    const { ledger, open } = bench({ limits: { bufferedFrames: 1 + random(40) } });
    const readers = [open(), open()];
    for (const reader of readers) await reader.until("caught_up");
    let waiting: LedgerEvent[][] = [];
    for (let command = 0; command < 40; command++) {
      waiting.push(ledger.write(...upTo(random(4)).map((n) => note(n))));
      if (random(3) === 0) {
        // Late, in any order, and some of them twice.
        for (const events of [...waiting, ...waiting.slice(0, random(3))].sort(() => random(3) - 1)) ledger.announce(events);
        waiting = [];
        if (random(2) === 0) await settle(random(4));
      }
    }
    ledger.record(note(77));
    const last = ledger.head.seq;
    for (const reader of readers) {
      await reader.until("ledger", ({ data }) => data.seq === last);
      assert.deepEqual(seqs(reader.frames), upTo(last));
    }
  });
}

test("STREAM-02 an event recorded from inside the announcement of another comes after it", async () => {
  const { ledger, open } = bench();
  const readers = [open(), open()];
  for (const reader of readers) await reader.until("caught_up");
  let nested = 0;
  ledger.onDurable(({ events }) => { if (nested < 5 && events[0]!.type === "handle.issued") ledger.record(note(++nested)); });
  ledger.record(note(50), note(51));
  for (const reader of readers) {
    await reader.until("ledger", ({ data }) => data.seq === 8);
    assert.deepEqual(seqs(reader.frames), upTo(8));
  }
});

test("STREAM-02 a hole in the ledger ends the streams instead of being skipped", async () => {
  const { ledger, open, seams } = bench();
  const reader = open();
  await reader.until("status");
  const { after } = ledger;
  ledger.after = (seq, bytes) => after.call(ledger, seq, bytes).filter((event) => event.seq !== 3);
  ledger.record(note(1), note(2), note(3));
  const frames = await reader.rest();
  assert.deepEqual(seqs(frames), [], "nothing was sent of a batch with a hole");
  assert.deepEqual(seams.log.entries.map(({ code }) => code), ["feed_failed"]);

  // Whoever comes back later loses nothing.
  ledger.after = after;
  const again = open();
  await again.until("caught_up");
  assert.deepEqual(seqs(again.frames), upTo(4));
});
