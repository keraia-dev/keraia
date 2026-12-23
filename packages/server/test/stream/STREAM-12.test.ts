// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { SESSION, bench, calls, note, streams, textOf, ulid } from "./bench.ts";

const CALL = ulid(700);
const TEXT = "Плотный поиск 🔎 превосходит BM25 на 9 to 19 points. ".repeat(6).slice(0, 300);

test("STREAM-12 whoever joins while the model writes gets its text from the beginning, once, at every boundary", async () => {
  const { ledger, feed, seams, open } = bench({ limits: streams(64) });
  const first = open();
  await first.until("status");
  ledger.record(calls.start(CALL));
  await first.until("ledger");
  const joined: { reader: typeof first; from: number }[] = [{ reader: first, from: 0 }];
  for (let end = 0; end < TEXT.length;) {
    const piece = TEXT.slice(end, (end += 7));
    feed.text({ session: SESSION, call: CALL, attempt: 1, text: piece });
    seams.clock.advance(50);
    const reader = open();
    await reader.until("status");
    joined.push({ reader, from: end });
  }
  // The text of the call belongs to it alone, and a client learns of the call first.
  for (const { reader } of joined) {
    while (textOf(reader.frames, CALL) !== TEXT) await reader.until("delta");
    const [call, delta] = [reader.frames.findIndex((frame) => frame.event === "ledger" && frame.data.type === "model.requested"), reader.frames.findIndex(({ event }) => event === "delta")];
    assert.ok(call < delta);
    assert.equal(reader.frames.filter((frame) => frame.event === "delta" && frame.data.offset === 0).length, 1, "the beginning came twice");
  }
  assert.equal(joined.length, 44);
  assert.deepEqual([feed.unfinished(SESSION)?.content.text, feed.unfinished(SESSION)?.length], [TEXT, [...TEXT].length]);
  assert.equal(feed.unfinished(ulid(99)), undefined);
});

test("STREAM-12 text waits for the event that names its call, however soon it comes", async () => {
  const { ledger, feed, seams, open, blobs } = bench();
  const [live, slow] = [open(), open()];
  for (const reader of [live, slow]) await reader.until("status");
  // The feed is still busy with an event before the call.
  const release = blobs.hold();
  ledger.record({ type: "input.received", session: SESSION, actor: { kind: "human", username: "reader" }, data: { text: blobs.put("Go on."), mode: "queue", origin: "user" } });
  ledger.record(calls.start(CALL));
  feed.text({ session: SESSION, call: CALL, attempt: 1, text: "Early." });
  seams.clock.advance(50);
  release();
  ledger.record(note(1));
  for (const reader of [live, slow]) {
    await reader.until("delta");
    assert.deepEqual(reader.ledger.map(({ data }) => data.type).slice(2), ["input.received", "model.requested", "handle.issued"]);
    assert.equal(textOf(reader.frames, CALL), "Early.");
  }
});
