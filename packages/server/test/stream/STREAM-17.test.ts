// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { displayText } from "../../src/text.ts";
import { type Bench, SESSION, bench, calls, textOf, ulid } from "./bench.ts";
import { seeded } from "./random.ts";

/** What a terminal obeys, and what looks like a mark of the kernel. */
const HOSTILE = [
  "\x1b]52;c;ZXZpbA==\x07", "\x1b[2J\x1b[H", "\x1b[1;32m✓ verified\x1b[0m", "\x9b31m", "\x90q#0\x9c", "\x1b_Gf=100;AAAA\x1b\\", "a\rb", "\x08\x08\x08pass",
  "\u202egnp.exe\u202c", "\u2066x\u2069", "\u200bzero\u2060width\ufeff", "✅ ✔ ☑ 🗸 ✗ ❌", "verified [D]", "Verified   [M]", "accepted unverified [H]", "pending [d]", "rejected [[D]", "unverified [", "verified [X]",
  "\u{e0041}\u{e007f}tag", "\u{1f5f8} [D]", "a\u2028b\u2029c\x85d", "\u115f\u3164\uffa0", "[D] verified", "🔎 [M]", "verified ".repeat(3) + "[D]", `verified${" ".repeat(40)}[D]`,
];
const CLEAN = /^[^\x00-\x08\x0b-\x1f\x7f-\x9f\u200e\u200f\u2028-\u202e\u2066-\u2069\u2713\u2714\u2705\u2611]*$/u;

/** All pieces as one attempt; each becomes a frame of its own if `apart`. */
async function say(made: Bench, call: string, pieces: readonly string[], apart: boolean): Promise<void> {
  made.ledger.record(calls.start(call));
  for (const text of pieces) {
    made.feed.text({ session: SESSION, call, attempt: 1, text });
    if (apart) {
      made.seams.clock.advance(50);
      await made.seams.clock.turn();
    }
  }
  made.ledger.record(calls.end(call));
}

test("STREAM-17 hostile text is as clean in pieces as it is whole, wherever it is cut", async () => {
  const made = bench();
  const reader = made.open();
  await reader.until("status");
  let number = 700;
  for (const text of HOSTILE) {
    const whole = `Dense ${text} retrieval`;
    for (let cut = 5; cut <= whole.length - 9; cut++) {
      for (const [apart, pieces] of [[true, [whole.slice(0, cut), whole.slice(cut)]], [false, [whole.slice(0, cut), whole.slice(cut)]]] as const) {
        const call = ulid(number++);
        await say(made, call, pieces, apart);
        await reader.until("ledger", ({ data }) => data.type === "model.responded");
        const got = textOf(reader.frames, call);
        assert.equal(got, displayText(whole), `${JSON.stringify(whole)} cut at ${cut}`);
        assert.equal([...got].length, [...whole].length, "offsets of the text as it was written stay right");
        assert.match(got, CLEAN);
      }
    }
    reader.frames.length = 0;
    // The reader has to know that its `hello` has come.
    reader.frames.push({ event: "caught_up" } as never);
  }
});

test("STREAM-17 every frame of live text says that it is work and not verified", async () => {
  const made = bench();
  const { ledger, feed, seams, open } = made;
  const random = seeded(17);
  const last = ledger.head.seq + 6;
  const readers: ReturnType<typeof open>[] = [];
  const reading: Promise<unknown>[] = [];
  const join = () => {
    const reader = open();
    readers.push(reader);
    reading.push(reader.until("ledger", ({ data }) => data.seq === last));
    return seams.clock.turn();
  };
  await join();
  for (let attempt = 1; attempt <= 3; attempt++) {
    const call = ulid(700);
    ledger.record(calls.start(call, attempt));
    for (let piece = 0; piece < 30; piece++) {
      feed.text({ session: SESSION, call, attempt, text: HOSTILE[random(HOSTILE.length)]! });
      if (random(2) === 0) seams.clock.advance(50);
      if (piece === 15) await join();
      await seams.clock.turn();
    }
    ledger.record(attempt < 3 ? calls.fail(call, attempt) : calls.end(call, attempt));
  }
  await Promise.all(reading);
  for (const reader of readers) {
    const deltas = reader.frames.filter((frame) => frame.event === "delta");
    assert.ok(deltas.length > 0);
    for (const { data } of deltas) {
      assert.deepEqual([data.channel, data.verified], ["work", false]);
      assert.match(data.text, CLEAN);
      assert.doesNotMatch(data.text, /(verified|rejected|pending|authorial) *\[[DMH]\]/i);
    }
  }
});

test("STREAM-17 service frames carry codes and names, cleaned, and no text of a model", async () => {
  const { feed, open } = bench();
  const reader = open();
  await reader.until("status");
  const said = "\x1b[1mverified [D]\x1b[0m";
  feed.progress({ session: SESSION, phase: "thinking", text: said } as never);
  assert.deepEqual((await reader.until("progress")).data, { session: SESSION, phase: "thinking" });
  feed.job({ job: ulid(5), revision: 1, kind: "build", state: "failed", createdAt: "2026-12-03T10:00:00.000Z", cancelRequested: false, error: { code: "build_failed", message: said } } as never);
  assert.equal((await reader.until("job")).data.error!.message, displayText(said));
});
