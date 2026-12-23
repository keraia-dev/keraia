// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { FastReader, at, bench, note, settle, upTo } from "./bench.ts";

test("STREAM-10 50,000 events reach a slow client while others are recorded, a batch at a time", { timeout: 60_000 }, async () => {
  const { ledger, seams, respond } = bench();
  ledger.write(...upTo(49_997).map((n) => note(n % 99_999, 150)));
  const slow = new FastReader(respond("start").body!);
  const live = new FastReader(respond(at(ledger, 49_000)).body!, 49_000);
  // The other one is at the end of the ledger long before.
  while (!live.events.has("caught_up")) await live.read();

  let seconds = 0;
  let largest = 0;
  while (!slow.events.has("caught_up")) {
    seams.clock.advance(1_000);
    seconds++;
    for (let n = 0; n < 100; n += 25) ledger.record(...upTo(24).map((n) => note(n)));
    for (let taken = 0; taken < 64 * 1024 && !slow.events.has("caught_up");) {
      const size = await slow.read();
      largest = Math.max(largest, size);
      taken += size;
    }
    // Everything of this second, although the other client is far behind.
    while (live.last < ledger.head.seq) await live.read();
  }
  assert.ok(largest <= 80 * 1024, `a piece of ${largest} bytes`);
  assert.ok(!live.events.has("behind") && !slow.events.has("behind"));
  assert.ok(seconds < 600, `${seconds} seconds`);
  while (slow.last < ledger.head.seq) await slow.read();
  assert.equal(slow.count, ledger.events.length, "each event once and in order");
});

test("STREAM-10 every connection gets at least one event further, so many short ones reach the end", async () => {
  const { ledger, open } = bench();
  ledger.write(...upTo(20).map((n) => note(n, 60_000)));
  let after = "start";
  for (let connection = 0; ; connection++) {
    assert.ok(connection <= ledger.events.length, "no progress");
    const reader = open(after);
    await reader.next();
    const frame = await reader.next();
    reader.close();
    if (frame?.event !== "ledger") break;
    after = frame.id;
    await settle(1);
  }
  assert.equal(after.split(".")[0], String(ledger.head.seq));
});
