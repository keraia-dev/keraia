// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { at, bench, note, seqs, settle, upTo } from "./bench.ts";

test("STREAM-11 a client that waits for its turn hears a heartbeat with its own position, and then gets everything", async () => {
  const { ledger, seams, open } = bench({ limits: { replays: 1 } });
  ledger.write(...upTo(20).map((n) => note(n)));
  const hold = seams.steps.hold("stream.replay");
  const first = open().until("caught_up");
  await hold.reached;
  const [fresh, returning] = [open(), open(at(ledger, 7))];
  const beats = Promise.all([fresh, returning].map(async (reader) => { for (let beat = 0; beat < 4; beat++) await reader.until("heartbeat"); }));
  for (let second = 0; second < 60; second++) {
    await settle(1);
    seams.clock.advance(1_000);
    // Something is recorded meanwhile; the heartbeat must not name it.
    if (second === 20) ledger.record(note(100));
  }
  await beats;
  const heads = (reader: typeof fresh) => reader.frames.flatMap((frame) => (frame.event === "heartbeat" ? [frame.data.head] : []));
  assert.deepEqual(new Set(heads(fresh)), new Set([at(ledger, 0)]));
  assert.deepEqual(new Set(heads(returning)), new Set([at(ledger, 7)]));
  assert.deepEqual([seqs(fresh.frames), seqs(returning.frames)], [[0], []], "there is one place, and somebody has it");
  hold.release();
  await Promise.all([first, fresh.until("caught_up"), returning.until("caught_up")]);
  assert.deepEqual(seqs(fresh.frames), upTo(23));
  assert.deepEqual(seqs(returning.frames), upTo(23, 8));
});

test("STREAM-11 32 clients and one place: each gets everything on its first connection, the longest wait first", async () => {
  const { ledger, open, seams } = bench({ limits: { replays: 1 } });
  ledger.write(...upTo(400).map((n) => note(n, 300)));
  const readers = upTo(31).map(() => open());
  const order: number[] = [];
  await Promise.all(readers.map(async (reader, index) => {
    await reader.until("ledger", ({ data }) => data.seq > 0);
    order.push(index);
    await reader.until("caught_up");
    assert.deepEqual(seqs(reader.frames), upTo(402));
  }));
  assert.deepEqual(order, upTo(31));
  assert.deepEqual(seams.log.entries, []);
});

test("STREAM-11 a client that has stopped reading holds no place", async () => {
  const { ledger, open, respond } = bench({ limits: { replays: 1 } });
  ledger.write(...upTo(400).map((n) => note(n, 300)));
  const dead = respond("start").body!.getReader();
  await dead.read();
  await dead.read();
  await settle();
  await open().until("caught_up");
});
