// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { SAMPLES } from "../../../schema/test/samples.ts";
import { bench, calls, draft, textOf, ulid } from "./bench.ts";

test("STREAM-25 the texts of two sessions never mix, however closely they come", async () => {
  const { ledger, feed, seams, open } = bench();
  const reader = open();
  await reader.until("status");
  const sessions = [{ session: ulid(2), call: ulid(700), text: "Dense retrieval outperforms BM25." }, { session: ulid(3), call: ulid(701), text: "Плотный поиск не всегда лучше...." }];
  for (const { session, call } of sessions) ledger.record(calls.start(call, 1, session));
  const last = ledger.head.seq + 2;
  const reading = reader.until("ledger", ({ data }) => data.seq === last);
  for (let index = 0; index < 33; index++) {
    for (const { session, call, text } of sessions) feed.text({ session, call, attempt: 1, text: text[index]! });
    if (index % 4 === 0) seams.clock.advance(50);
    if (index % 6 === 0) await seams.clock.turn();
  }
  for (const { session, call } of sessions) ledger.record(calls.end(call, 1, session));
  await reading;
  for (const { session, call, text } of sessions) {
    assert.equal(textOf(reader.frames, call), text);
    const deltas = reader.frames.filter((frame) => frame.event === "delta" && frame.data.call === call);
    assert.ok(deltas.length > 1);
    for (const frame of deltas) assert.equal(frame.event === "delta" && frame.data.session, session);
  }
  // Every frame of a session says which.
  for (const { data } of reader.ledger.slice(2)) assert.ok(data.session);
});

test("STREAM-25 the choice of a branch is an event that names the document", async () => {
  const { ledger, open } = bench();
  const reader = open();
  await reader.until("status");
  ledger.record(draft("document.branch_selected", SAMPLES["document.branch_selected"][0]!, { session: undefined as never }));
  const { data } = await reader.until("ledger");
  assert.deepEqual(data.data, SAMPLES["document.branch_selected"][0]!);
});
