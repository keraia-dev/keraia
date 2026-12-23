// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { bench, note, seqs, settle, streams, upTo } from "./bench.ts";

type Body = { cancel(): Promise<void> };
/** Every way in which the end of a connection can reach the feed, alone or twice. */
const WAYS = {
  "only the request is aborted": async (_body: Body, abort: AbortController) => { abort.abort(); },
  "only the body is cancelled": async (body: Body) => { await body.cancel(); },
  "aborted, then cancelled": async (body: Body, abort: AbortController) => { abort.abort(); await body.cancel(); },
  "cancelled, then aborted": async (body: Body, abort: AbortController) => { await body.cancel(); abort.abort(); },
};
const MOMENTS = ["hello", "event: ledger", "event: caught_up", "event: status"];

for (const [name, leave] of Object.entries(WAYS)) {
  test(`STREAM-20 100 clients leave, and each gives back one place: ${name}`, async () => {
    const { ledger, seams, open, respond } = bench({ limits: streams(3) });
    ledger.write(...upTo(100).map((n) => note(n, 500)));
    const staying = open();
    await staying.until("status");
    for (let round = 0; round < 100; round++) {
      const abort = new AbortController();
      const body = respond("start", { signal: abort.signal }).body!.getReader();
      const moment = MOMENTS[round % 5];
      let text = "";
      while (moment && !text.includes(moment)) text += new TextDecoder().decode((await body.read()).value);
      // Sometimes while the feed is waiting for something new.
      const pending = round % 2 ? body.read() : undefined;
      if (round % 3 === 0) await settle(1);
      await leave(body, abort);
      await pending;
      if (round % 10 === 0) ledger.record(note(round));
    }
    await settle();
    // Two places are free, not one and not three.
    const [a, b] = [open(), open()];
    await a.until("status");
    await b.until("status");
    assert.throws(() => open(), { code: "too_many_streams" });
    // And whoever stayed is still there, once.
    ledger.record(note(500));
    await staying.until("ledger", ({ data }) => data.seq === ledger.head.seq);
    assert.deepEqual(seqs(staying.frames), upTo(ledger.head.seq));
    // Neither heartbeats nor limits of time are left behind for the others.
    seams.clock.advance(3_600_000);
    await settle();
    assert.deepEqual(seams.log.entries, []);
  });
}

test("STREAM-20 a client that is gone before the answer is made takes no place and no timer", async () => {
  const { seams, open, respond } = bench({ limits: streams(1) });
  const signal = AbortSignal.abort();
  for (let round = 0; round < 100; round++) {
    const body = respond("start", { signal }).body!.getReader();
    assert.equal((await body.read()).done, true);
  }
  await open().until("status");
  assert.deepEqual(seams.log.entries, []);
});

for (const step of ["stream.replay", "stream.replayed", "stream.join"]) {
  test(`STREAM-20 a client that leaves at ${step} is forgotten, and nothing is sent to it later`, async () => {
    const { ledger, seams, open, respond } = bench({ limits: { ...streams(1), replays: 1 } });
    const hold = seams.steps.hold(step);
    const abort = new AbortController();
    const body = respond("start", { signal: abort.signal }).body!.getReader();
    const reading = (async () => { while (!(await body.read()).done); })();
    await hold.reached;
    abort.abort();
    await reading;
    hold.release();
    await settle();
    ledger.reads.length = 0;
    ledger.record(note(1));
    await settle();
    assert.deepEqual(ledger.reads, [], "the feed works for a client that has left");
    // The only connection and the only place for a replay are free again.
    const next = open();
    await next.until("status");
    assert.deepEqual(seqs(next.frames), upTo(2));
    assert.deepEqual(seams.log.entries, []);
  });
}
