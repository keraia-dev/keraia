// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { SESSION, bench, calls, note, settle, textOf, ulid } from "./bench.ts";

const CALL = ulid(700);

test("STREAM-13 nothing is added to a text after its call has ended", async () => {
  const { ledger, feed, seams, open } = bench();
  const [reader, stalled] = [open(), open()];
  for (const one of [reader, stalled]) await one.until("status");
  const say = (text: string) => feed.text({ session: SESSION, call: CALL, attempt: 1, text });
  ledger.record(calls.start(CALL));
  say("The result ");
  seams.clock.advance(50);
  await reader.until("delta");
  // Waits to be joined with more when the call ends.
  say("is ");
  ledger.record(calls.fail(CALL));
  for (const late of ["9", " to", " 19", " points", "."]) {
    say(late);
    seams.clock.advance(50);
    await settle(1);
  }
  ledger.record(note(1));
  for (const one of [reader, stalled]) await one.until("ledger", ({ data }) => data.seq === 4);
  assert.equal(textOf(reader.frames, CALL), "The result is ");
  const end = reader.frames.findIndex((frame) => frame.event === "ledger" && frame.data.type === "model.responded");
  assert.ok(reader.frames.slice(end).every(({ event }) => event !== "delta"), "text after the end of the call");
  // Who has not read any of it gets either all or nothing.
  assert.ok(["", "The result is "].includes(textOf(stalled.frames, CALL)));
  assert.equal(feed.unfinished(SESSION), undefined);
});

test("STREAM-13 only an attempt that the ledger knows as open has live text", async () => {
  const { ledger, feed, seams, open } = bench();
  const reader = open();
  await reader.until("status");
  // Before it began, by another session, of another role.
  feed.text({ session: SESSION, call: CALL, attempt: 1, text: "A" });
  ledger.record(calls.start(CALL));
  feed.text({ session: ulid(3), call: CALL, attempt: 1, text: "B" });
  feed.text({ session: SESSION, call: CALL, attempt: 2, text: "C" });
  const audit = calls.start(ulid(701));
  ledger.record({ ...audit, data: { ...audit.data, role: "auditor" } as typeof audit.data });
  feed.text({ session: SESSION, call: ulid(701), attempt: 1, text: "D" });
  feed.text({ session: SESSION, call: CALL, attempt: 1, text: "right" });
  seams.clock.advance(50);
  const { data } = await reader.until("delta");
  assert.deepEqual([data.call, data.text, data.offset], [CALL, "right", 0]);
  await settle();
  ledger.record(note(1));
  await reader.until("ledger", ({ data: event }) => event.seq === ledger.head.seq);
  assert.equal(reader.frames.filter(({ event }) => event === "delta").length, 1);
});
