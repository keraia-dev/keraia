// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { type Bench, at, bench, draft, note, seqs, settle, upTo } from "./bench.ts";

const grown = (events: number, limits = {}): Bench => {
  const made = bench({ limits });
  made.ledger.write(...upTo(events - 3).map((n) => note(n)));
  return made;
};

for (const step of ["stream.replay", "stream.replayed", "stream.join", "stream.joined"]) {
  test(`STREAM-05 an event recorded at ${step} arrives once, whichever way it takes`, async () => {
    const { ledger, seams, open } = grown(51);
    seams.steps.at(step, () => { ledger.record(note(51)); });
    const stream = open(at(ledger, 42));
    await stream.until("caught_up");
    if (stream.ledger.at(-1)!.data.seq === 50) await stream.until("ledger");
    ledger.record(note(52));
    await stream.until("ledger", ({ data }) => data.seq === 52);
    assert.deepEqual(seqs(stream.frames), upTo(52, 43));
    // `caught_up` names what was delivered; the reader has compared the two.
    const heads = stream.frames.flatMap((frame) => (frame.event === "caught_up" ? [frame.data.head] : []));
    assert.deepEqual(heads, [at(ledger, step === "stream.joined" ? 50 : 51)]);
  });
}

test("STREAM-05 a long history and a small buffer: one connection, everything once, while the ledger grows", async () => {
  const { ledger, open } = grown(5_000, { bufferedFrames: 8 });
  const stream = open();
  let recorded = 0;
  while (stream.frames.at(-1)?.event !== "caught_up" || recorded < 500) {
    await stream.next();
    if (stream.frames.length % 10 === 0 && recorded < 500) ledger.record(note(++recorded));
  }
  ledger.record(note(99_999));
  await stream.until("ledger", ({ data }) => data.seq === 5_500);
  assert.deepEqual(seqs(stream.frames), upTo(5_500));
});

test("STREAM-05 a client that joins while the feed is busy with an event it has already read gets that event once", async () => {
  const { ledger, blobs, open } = bench();
  const first = open();
  await first.until("status");
  // The text of this event is slow for the feed, and quick for the client that reads history.
  const release = blobs.hold();
  ledger.record(draft("input.received", { text: blobs.put("Go on.") as never, mode: "queue", origin: "user" }), note(1));
  await settle();
  const second = open();
  assert.equal((await second.until("caught_up")).data.head, at(ledger, 3));
  release();
  ledger.record(note(2));
  for (const reader of [first, second]) {
    await reader.until("ledger", ({ data }) => data.seq === 4);
    assert.deepEqual(seqs(reader.frames), upTo(4));
    assert.ok(reader.frames.every(({ event }) => event !== "behind"));
  }
});

test("STREAM-05 a client that joins before the feed has looked at a new event takes it from nobody", async () => {
  const { ledger, seams: { clock }, open } = bench();
  const first = open();
  await first.until("status");
  // The next turn is that of the feed. Everybody after it goes on at once.
  const { turn } = clock;
  const { promise, resolve } = Promise.withResolvers<void>();
  clock.turn = () => { clock.turn = turn; return promise; };
  ledger.record(note(1));
  const second = open();
  assert.equal((await second.until("caught_up")).data.head, at(ledger, 2));
  resolve();
  await first.until("ledger");
  ledger.record(note(2));
  for (const reader of [first, second]) {
    await reader.until("ledger", ({ data }) => data.seq === 3);
    assert.deepEqual(seqs(reader.frames), upTo(3));
    assert.ok(reader.frames.every(({ event }) => event !== "behind"));
  }
});
