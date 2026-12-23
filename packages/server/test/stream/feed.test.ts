// SPDX-License-Identifier: AGPL-3.0-only

// What the feed promises beyond the cases of the catalogue: how a stream ends, where frames that are no facts stand,
// and that it does nothing while nobody listens.

import assert from "node:assert/strict";
import { test } from "node:test";
import { cursorOf } from "../../src/ports/index.ts";
import { encodeFrame } from "../../src/stream/encode.ts";
import { Follower } from "../../src/stream/follower.ts";
import { Ring, type SharedFrame } from "../../src/stream/ring.ts";
import { StreamReader } from "../support/stream.ts";
import { ManualClock } from "../support/seams.ts";
import { type Bench, SESSION, bench, calls, note, seqs, settle, streams, ulid, upTo } from "./bench.ts";

const activity = (used: number) => ({ session: SESSION, state: "running" as const, steps: { used, limit: 200 }, unreadInputs: 0, pendingChecks: 0 });

for (const why of ["stopping", "restarting"] as const) {
  test(`a stop sends live clients what is recorded and still on its way, then bye: ${why}`, async () => {
    const made = bench();
    const [a, b] = [made.open(), made.open()];
    for (const reader of [a, b]) await reader.until("status");
    made.ledger.record(...upTo(99).map((n) => note(n, 100)));
    const stopped = made.stop(why);
    for (const reader of [a, b]) {
      const frames = await reader.rest();
      assert.deepEqual(seqs(reader.frames), upTo(101));
      assert.deepEqual(frames.at(-1), { event: "bye", data: { reason: why } });
    }
    await stopped;
  });
}

test("a stop does not wait for a client that reads history or waits for its turn: it says bye at once", async () => {
  const made = bench({ limits: { replays: 1 } });
  made.ledger.write(...upTo(5_000).map((n) => note(n, 300)));
  const hold = made.seams.steps.hold("stream.replay");
  const [a, b] = [made.open(), made.open()];
  const ends = Promise.all([a, b].map((reader) => reader.rest()));
  await hold.reached;
  await settle();
  const stopped = made.stop();
  for (const frames of await ends) assert.deepEqual(frames.map(({ event }) => event), ["hello", "ledger", "bye"]);
  await stopped;
  hold.release();
  await settle();
  assert.deepEqual(made.seams.log.entries, []);
});

test("a stop waits one second for a client that takes nothing", async () => {
  const made = bench();
  const dead = made.respond("start").body!.getReader();
  let over = false;
  const stopped = made.stop().then(() => { over = true; });
  await settle();
  made.seams.clock.advance(999);
  await settle();
  assert.equal(over, false);
  made.seams.clock.advance(1);
  await stopped;
  while (!(await dead.read()).done);
});

test("a frame that is no fact keeps its place among the events", async () => {
  const { ledger, feed, open, status, blobs } = bench();
  const reader = open();
  await reader.until("status");
  // The first event waits for its text, so all the others wait behind it.
  const release = blobs.hold();
  ledger.record({ type: "input.received", session: SESSION, actor: { kind: "human", username: "reader" }, data: { text: blobs.put("Go on."), mode: "queue", origin: "user" } });
  feed.session(activity(1));
  ledger.record(note(1), note(2));
  feed.session(activity(2));
  status({ state: "stopping", warnings: [], upstreams: [] });
  await settle();
  ledger.record(note(3));
  release();
  await reader.until("ledger", ({ data }) => data.seq === 5);
  const seen = reader.frames.slice(5).map((frame) => (frame.event === "ledger" ? frame.data.seq : frame.event === "session" ? `used ${frame.data.steps.used}` : frame.event));
  assert.deepEqual(seen, [2, "used 1", 3, 4, "used 2", "status", 5]);
});

test("while nobody is connected nothing is read, encoded or kept", async () => {
  const { ledger, feed, seams, open } = bench();
  const first = open();
  await first.until("status");
  first.close();
  await settle();
  ledger.reads.length = 0;
  for (let n = 0; n < 100; n++) {
    ledger.record(note(n));
    feed.progress({ session: SESSION, phase: "thinking" });
  }
  await settle();
  assert.deepEqual(ledger.reads, []);
  const later = open();
  await later.until("status");
  ledger.record(note(100));
  await later.until("ledger");
  assert.deepEqual(seqs(later.frames), upTo(102));
  assert.ok(later.frames.every(({ event }) => event !== "progress"));
  assert.deepEqual(seams.log.entries, []);
});

test("the text in progress is there for a reader of the session, as far as streams may have it", () => {
  const { ledger, feed, seams } = bench();
  const call = ulid(700);
  ledger.record(calls.start(call, 2));
  feed.text({ session: SESSION, call, attempt: 2, text: "verified " });
  assert.equal(feed.unfinished(SESSION)?.content.text, "", "a client would have to wait for it, too");
  feed.text({ session: SESSION, call, attempt: 2, text: "[D] \x1b[31mно" });
  seams.clock.advance(50);
  assert.deepEqual(feed.unfinished(SESSION), {
    call, attempt: 2, length: 20, content: { channel: "work", verified: false, text: "verified \ufffdD\ufffd \ufffd[31mно", marks: feed.unfinished(SESSION)!.content.marks, truncated: false },
  });
  ledger.record(calls.end(call, 2));
  assert.equal(feed.unfinished(SESSION), undefined);
});

test("the shared frames are limited in number and in bytes, and keep their numbers", () => {
  const ring = new Ring(4_096);
  const large = new Uint8Array(64 * 1024);
  for (let count = 0; count < 1_000; count++) ring.push({ bytes: large });
  assert.deepEqual([ring.end, ring.end - ring.oldest], [1_000, 128], "8 MiB");
  for (let count = 0; count < 5_000; count++) ring.push({ bytes: new Uint8Array(10), subject: "s" });
  assert.deepEqual([ring.end, ring.end - ring.oldest], [6_000, 4_096]);
  assert.ok(ring.isLatest("s", 5_999) && !ring.isLatest("s", 5_998));
  ring.clear();
  assert.deepEqual([ring.end, ring.oldest], [6_000, 6_000]);
});

test("a client never gets an event after a missing one: it goes back to the ledger for it", async () => {
  // A ring with a hole. The feed makes none; if it ever does, a client must not be the one that finds out.
  const { ledger } = bench();
  ledger.write(...upTo(5).map((n) => note(n)));
  const frame = (seq: number): SharedFrame => {
    const { id, ts, type, actor, hash, session } = ledger.events[seq]!;
    const at = { seq, hash };
    return { at, bytes: encodeFrame({ event: "ledger", id: cursorOf(at), data: { seq, id, ts, type, actor, ...(session && { session }), data: { handle: "q:00000", kind: "search" } } } as never) };
  };
  const ring = new Ring(10);
  let left = 0;
  const follower = new Follower({
    clock: new ManualClock(), heartbeatMs: 15_000, stalledMs: 60_000, batchBytes: 65_536, from: { seq: 2, hash: ledger.events[2]!.hash }, onEnd() {},
    hello: { event: "hello", data: { api: "1.0", projection: "p", project: ulid(1), instance: ulid(2), head: cursorOf(ledger.head), heartbeatMs: 15_000 } } as never,
    source: {
      ring, texts: [], head: ledger.head, part() { left++; },
      replay: async (seq) => (left > 0 ? upTo(ledger.head.seq, seq + 1).map(frame) : []),
      async join() { const next = ring.end; if (left === 0) for (const seq of [3, 4, 6]) ring.push(frame(seq)); return { next, present: [] }; },
    },
  });
  const reader = new StreamReader(follower.body, new AbortController(), cursorOf(ledger.events[2]!));
  await reader.until("caught_up");
  await reader.until("caught_up");
  assert.deepEqual(reader.frames.map((one) => (one.event === "ledger" ? one.data.seq : one.event)), ["hello", "caught_up", 3, 4, "behind", 5, 6, 7, "caught_up"]);
});

test("the last status, session and job come after every caught_up, and what has ended does not", async () => {
  const { feed, open } = bench({ limits: streams(8) });
  const job = (state: string, more = {}) => ({ job: ulid(5), revision: 1, kind: "build", state, createdAt: "2026-12-03T10:00:00.000Z", cancelRequested: false, ...more }) as Parameters<Bench["feed"]["job"]>[0];
  const kinds = async () => {
    const reader = open();
    await reader.until("status");
    await settle();
    const { frames } = reader;
    reader.close();
    while (await reader.next());
    return frames.slice(3).map(({ event }) => event);
  };
  assert.deepEqual(await kinds(), ["caught_up", "status"]);
  feed.session(activity(1));
  feed.job(job("running"));
  assert.deepEqual(await kinds(), ["caught_up", "status", "session", "job"]);
  feed.session({ ...activity(1), state: "ended" } as never);
  feed.job(job("done", { endedAt: "2026-12-03T10:00:01.000Z" }));
  assert.deepEqual(await kinds(), ["caught_up", "status"]);
});
