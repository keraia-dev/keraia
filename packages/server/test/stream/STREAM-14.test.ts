// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { SESSION, bench, calls, textOf, ulid } from "./bench.ts";

const CALL = ulid(700);

test("STREAM-14 each attempt has a text of its own that begins at 0, also for a client that joins during the second", async () => {
  const { ledger, feed, seams, open } = bench();
  const early = open();
  await early.until("status");
  const attempts = ["The result is 9", "The result ", "Dense retrieval outperforms BM25."];
  const readers = [early];
  for (const [index, text] of attempts.entries()) {
    const attempt = index + 1;
    ledger.record(calls.start(CALL, attempt));
    for (const piece of text.match(/.{1,5}/g)!) {
      feed.text({ session: SESSION, call: CALL, attempt, text: piece });
      seams.clock.advance(50);
      await early.until("delta");
    }
    if (attempt === 2) {
      const late = open();
      await late.until("delta");
      readers.push(late);
    }
    ledger.record(attempt < 3 ? calls.fail(CALL, attempt) : calls.end(CALL, attempt));
  }
  for (const reader of readers) {
    await reader.until("ledger", ({ data }) => data.seq === ledger.head.seq);
    assert.equal(textOf(reader.frames, CALL, 3), attempts[2]);
    assert.equal(textOf(reader.frames, CALL, 2), attempts[1]);
    // Every delta lies between the events of its own attempt.
    let open = 0;
    for (const frame of reader.frames) {
      if (frame.event === "ledger" && frame.data.type === "model.requested") open = (frame.data.data as { attempt: number }).attempt;
      if (frame.event === "ledger" && frame.data.type === "model.responded") open = 0;
      if (frame.event === "delta") assert.equal(frame.data.attempt, open);
    }
  }
  assert.equal(textOf(early.frames, CALL, 1), attempts[0]);
  assert.equal(textOf(readers[1]!.frames, CALL, 1), "", "the first attempt was over");
});
