// SPDX-License-Identifier: AGPL-3.0-only

// That a provider response is decoded across its chunks is tested where that is done: packages/providers/test/stream.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { StreamReader } from "../support/stream.ts";
import { SESSION, bench, calls, settle, textOf, ulid } from "./bench.ts";

const TEXT = "Ёж 漢字 👩‍🔬 é́ 𝔘 9–19 %";

test("STREAM-16 a text cut at any UTF-16 unit arrives as it was", async () => {
  const { ledger, feed, seams, open } = bench();
  const reader = open();
  await reader.until("status");
  for (let cut = 1; cut < TEXT.length; cut++) {
    const call = ulid(700 + cut);
    ledger.record(calls.start(call));
    for (const text of [TEXT.slice(0, cut), TEXT.slice(cut)]) {
      feed.text({ session: SESSION, call, attempt: 1, text });
      seams.clock.advance(50);
      await settle(1);
    }
    ledger.record(calls.end(call));
    await reader.until("ledger", ({ data }) => data.type === "model.responded");
    assert.equal(textOf(reader.frames, call), TEXT, `cut at ${cut}`);
  }
  assert.ok(reader.frames.every((frame) => frame.event !== "delta" || frame.data.text.isWellFormed()));
});

test("STREAM-16 half of a pair at the end of a call becomes one replacement character", async () => {
  const { ledger, feed, seams, open } = bench();
  const reader = open();
  await reader.until("status");
  const call = ulid(700);
  ledger.record(calls.start(call));
  feed.text({ session: SESSION, call, attempt: 1, text: "a\ud83d" });
  seams.clock.advance(50);
  assert.equal((await reader.until("delta")).data.text, "a", "it may still become a pair");
  ledger.record(calls.end(call));
  assert.deepEqual((({ text, offset }) => ({ text, offset }))((await reader.until("delta")).data), { text: "\ufffd", offset: 1 });
});

test("STREAM-16 a long text is cut into frames between code points", async () => {
  const { ledger, feed, seams, open } = bench();
  const reader = open();
  await reader.until("status");
  const call = ulid(700);
  const long = "a" + "🔎".repeat(40_000);
  ledger.record(calls.start(call));
  feed.text({ session: SESSION, call, attempt: 1, text: long });
  seams.clock.advance(50);
  while (textOf(reader.frames, call) !== long) await reader.until("delta");
  assert.ok(reader.frames.filter(({ event }) => event === "delta").length > 4);
});

test("STREAM-16 the bytes of a stream may be cut anywhere", async () => {
  const { ledger, feed, seams, respond } = bench();
  const call = ulid(700);
  ledger.record(calls.start(call));
  feed.text({ session: SESSION, call, attempt: 1, text: TEXT });
  seams.clock.advance(50);
  const whole = respond("start").body!.getReader();
  const single = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value } = await whole.read();
      for (const byte of value ?? []) controller.enqueue(Uint8Array.of(byte));
    },
  });
  const reader = new StreamReader(single, new AbortController(), "start");
  await reader.until("delta");
  assert.equal(textOf(reader.frames, call), TEXT);
});
