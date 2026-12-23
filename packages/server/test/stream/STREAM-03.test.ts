// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { bench, draft, note, seqs, settle, streams, ulid } from "./bench.ts";

test("STREAM-03 a connection that is gone without a word costs the others nothing", async () => {
  const { ledger, seams, open, respond } = bench({ limits: streams(3) });
  const one = open();
  const body = respond("start").body!.getReader();
  const three = open();
  for (const reader of [one, three]) await reader.until("status");
  while (!new TextDecoder().decode((await body.read()).value).includes("event: status"));
  // The reader of the second goes while its next `pull` waits, and nobody aborts the request.
  const pending = body.read();
  await settle();
  await body.cancel();
  await pending;
  ledger.record(note(43));
  for (const reader of [one, three]) assert.equal((await reader.until("ledger")).data.seq, 2);
  // Neither does its timer end the process.
  seams.clock.advance(15_000);
  for (const reader of [one, three]) await reader.until("heartbeat");
  await open().until("status");
  assert.deepEqual(seams.log.entries, []);
});

test("STREAM-03 an event that cannot be shown is withheld for everybody, once in the log, and the feed goes on", async () => {
  const { ledger, seams, open } = bench();
  const readers = [open(), open()];
  for (const reader of readers) await reader.until("status");
  const [, broken] = ledger.record(note(1), draft("claim.retracted", { claim: ulid(9), version: 1, reason: "section_replaced" }), note(2));
  readers.push(open());
  for (const reader of readers) {
    await reader.until("ledger", ({ data }) => data.seq === 4);
    assert.deepEqual(seqs(reader.frames), [0, 1, 2, 3, 4]);
    const { data } = reader.ledger[3]!;
    assert.deepEqual([data.type as string, data.data, data.withheld, data.id, data.ts], ["withheld.event", {}, true, broken!.id, broken!.ts]);
  }
  assert.deepEqual(seams.log.entries.map(({ code, facts }) => [code, facts["seq"], facts["type"]]), [["view_failed", 3, "claim.retracted"]]);
});

test("STREAM-03 trouble while events are published never reaches the command that recorded them", async () => {
  const { ledger, seams, open } = bench();
  const reader = open();
  await reader.until("status");
  const { after } = ledger;
  ledger.after = () => { throw new Error("the disk is gone"); };
  assert.doesNotThrow(() => ledger.record(note(1)));
  assert.deepEqual(await reader.rest(), []);
  assert.deepEqual(seams.log.entries.map(({ code }) => code), ["feed_failed"]);
  ledger.after = after;
  await open().until("caught_up");
});
