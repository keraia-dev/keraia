// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { bench, calls, note, seqs, settle, streams, textOf, ulid, upTo } from "./bench.ts";

const CALL = ulid(700);

test("STREAM-09 a client that stops reading falls out of the buffer, goes on from the ledger and is live again", async () => {
  const { ledger, feed, seams, open } = bench({ limits: { bufferedFrames: 64 } });
  const [quick, slow] = [open(), open()];
  for (const reader of [quick, slow]) await reader.until("status");
  ledger.record(calls.start(CALL));
  feed.text({ session: ulid(2), call: CALL, attempt: 1, text: "The whole " });
  seams.clock.advance(50);
  await slow.until("delta");
  const total = 5_000;
  for (let recorded = 0; recorded < total; recorded += 50) {
    ledger.record(...upTo(49).map((n) => note(n, 800)));
    if (recorded % 500 === 0) feed.progress({ session: ulid(2), phase: "thinking" });
    // The other client notices nothing.
    await quick.until("ledger", ({ data }) => data.seq === ledger.head.seq);
  }
  assert.deepEqual(quick.frames.filter(({ event }) => event === "behind"), []);

  feed.text({ session: ulid(2), call: CALL, attempt: 1, text: "sentence." });
  seams.clock.advance(50);
  await slow.until("caught_up");
  assert.deepEqual(seqs(slow.frames), upTo(ledger.head.seq));
  assert.equal(slow.frames.filter(({ event }) => event === "behind").length, 1);
  assert.deepEqual(slow.frames.slice(slow.frames.findIndex(({ event }) => event === "behind")).filter(({ event }) => event === "progress" || event === "delta"), [], "a client that is behind gets only facts");
  // The state of now, as after the first `caught_up`, and the live text from its beginning.
  await slow.until("status");
  // A client forgets live text when it falls behind.
  assert.deepEqual((({ data: { offset, text } }) => ({ offset, text }))(await slow.until("delta")), { offset: 0, text: "The whole sentence." });
  assert.equal(textOf(slow.frames, CALL), "The whole sentence.");
});

test("STREAM-09 a slow client that is still in the buffer gets every event, the last state and no passing frame", async () => {
  const { ledger, feed, open } = bench();
  const slow = open();
  await slow.until("status");
  const session = ulid(2);
  for (let used = 1; used <= 200; used++) {
    ledger.record(note(used));
    feed.progress({ session, phase: "thinking" });
    feed.session({ session, state: "running", steps: { used, limit: 200 }, unreadInputs: 0, pendingChecks: 0 });
  }
  await settle(20);
  await slow.until("session", ({ data }) => data.steps.used === 200);
  assert.deepEqual(seqs(slow.frames), upTo(201));
  assert.ok(slow.frames.filter(({ event }) => event === "progress").length <= 64);
  assert.ok(slow.frames.filter(({ event }) => event === "session").length <= 65);
  assert.deepEqual(slow.frames.filter(({ event }) => event === "behind"), []);
});

test("STREAM-09 a connection holds one batch and asks the ledger for the next only when that is taken", async () => {
  const { ledger, open } = bench();
  ledger.write(...upTo(4_999).map((n) => note(n, 800)));
  const slow = open();
  // 5 MiB wait in the ledger. Nothing leaves it before somebody wants it, and then one batch.
  await settle(50);
  assert.deepEqual(ledger.reads, []);
  await slow.until("ledger");
  await settle(50);
  assert.deepEqual(ledger.reads, [-1]);
  await slow.until("ledger");
  await settle(50);
  assert.deepEqual(ledger.reads, [-1, 0]);
  await slow.until("caught_up");
  assert.deepEqual(seqs(slow.frames), upTo(5_001));
});

test("STREAM-09 a connection that takes nothing for 60 seconds is closed, and one that takes little is not", async () => {
  const { ledger, seams, open, respond } = bench({ limits: streams(2) });
  ledger.write(...upTo(999).map((n) => note(n, 800)));
  const slow = open();
  const pass = async (seconds: number) => {
    for (let second = 1; second <= seconds; second++) {
      seams.clock.advance(1_000);
      if (second % 20 === 0) await slow.until("ledger", ({ data }) => data.seq % 70 === 0);
      await settle(1);
    }
  };
  // One that has taken nothing at all, and one that has taken a piece of history.
  for (const taken of [0, 3]) {
    const dead = respond("start").body!.getReader();
    for (let piece = 0; piece < taken; piece++) await dead.read();
    await settle();
    await pass(59);
    assert.throws(() => respond("start"), { code: "too_many_streams" }, "closed too early");
    await pass(2);
    let waiting = 0;
    while (!(await dead.read()).done) waiting++;
    assert.ok(waiting <= 1, `${waiting} pieces were waiting for a dead client`);
  }
  await slow.until("caught_up");
  assert.deepEqual(seqs(slow.frames), upTo(1_001));
});
