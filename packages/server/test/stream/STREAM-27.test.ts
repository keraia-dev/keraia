// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { StreamFrame } from "../../src/contract/index.ts";
import { bench, calls, textOf, ulid } from "./bench.ts";

type Delta = Extract<StreamFrame, { event: "delta" }>;
const sessions = [2, 3, 4, 5].map((n) => ({ session: ulid(n), call: ulid(700 + n) }));

for (const busy of [false, true]) {
  test(`STREAM-27 10,000 small pieces of four sessions become few frames${busy ? ", and fewer while live frames give way" : ""}`, { timeout: 30_000 }, async () => {
    const { ledger, feed, load, seams, open } = bench();
    const reader = open();
    await reader.until("status");
    for (const { session, call } of sessions) ledger.record(calls.start(call, 1, session));
    load.live = busy;
    const texts = new Map(sessions.map(({ call }) => [call, ""]));
    const last = ledger.head.seq + sessions.length;
    const reading = reader.until("ledger", ({ data }) => data.seq === last);
    // 200 pieces per second in each session.
    for (let piece = 0; piece < 2_500; piece++) {
      for (const [index, { session, call }] of sessions.entries()) {
        const text = String.fromCharCode(97 + ((piece + index * 7) % 26));
        texts.set(call, texts.get(call)! + text);
        feed.text({ session, call, attempt: 1, text });
      }
      seams.clock.advance(5);
      if (piece % 10 === 9) await seams.clock.turn();
    }
    const elapsed = 2_500 * 5;
    for (const { session, call } of sessions) ledger.record(calls.end(call, 1, session));
    await reading;
    for (const { session, call } of sessions) {
      const deltas = reader.frames.filter((frame): frame is Delta => frame.event === "delta" && frame.data.call === call);
      assert.ok(deltas.length > 1 && deltas.length <= elapsed / (busy ? 500 : 50) + 1, `${deltas.length} frames`);
      assert.ok(deltas.every(({ data }) => data.session === session && !data.verified && data.channel === "work"));
      assert.equal(textOf(reader.frames, call), texts.get(call));
    }
  });
}

test("STREAM-27 much text at once does not wait for the time", async () => {
  const { ledger, feed, seams, open } = bench();
  const reader = open();
  await reader.until("status");
  const { session, call } = sessions[0]!;
  ledger.record(calls.start(call, 1, session));
  await reader.until("ledger");
  feed.text({ session, call, attempt: 1, text: "x".repeat(4_096) });
  assert.equal((await reader.until("delta")).data.text.length, 4_096);
  assert.equal(seams.clock.monotonic(), 0);
});
