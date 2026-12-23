// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { SAMPLES } from "../../../schema/test/samples.ts";
import { SESSION, bench, calls, draft, seqs, settle, textOf, ulid, upTo } from "./bench.ts";

test("STREAM-21 without clients a turn goes on; a later one gets the text in progress whole and everything that was recorded", async () => {
  const { ledger, feed, seams, open, blobs } = bench();
  const call = ulid(700);
  const only = open();
  await only.until("status");
  ledger.record(calls.start(call));
  feed.text({ session: SESSION, call, attempt: 1, text: "Dense " });
  seams.clock.advance(50);
  await only.until("delta");
  only.close();
  await settle();

  // Nobody is there. A question is asked, and nobody but a person answers it.
  feed.text({ session: SESSION, call, attempt: 1, text: "retrieval " });
  seams.clock.advance(50);
  ledger.record(draft("tool.called", { ...SAMPLES["tool.called"][0]!, arguments: blobs.put("{}") as never }));
  const question = { ...SAMPLES["escalation.raised"][0]!, message: blobs.put("Which one?") as never };
  ledger.record(draft("escalation.raised", question));
  feed.session({ session: SESSION, state: "paused", steps: { used: 1, limit: 2 }, unreadInputs: 0, pendingChecks: 0 } as never);
  feed.text({ session: SESSION, call, attempt: 1, text: "wins." });
  seams.clock.advance(50);
  await settle();
  assert.equal(ledger.head.seq, 4, "the feed records nothing by itself");

  const later = open();
  await later.until("delta");
  assert.equal(textOf(later.frames, call), "Dense retrieval wins.");
  assert.equal(later.frames.findLast((frame) => frame.event === "session")!.data.state, "paused");
  ledger.record(calls.end(call), draft("assistant.visible", { call, text: blobs.put("Dense retrieval wins.") } as never));
  await later.until("ledger", ({ data }) => data.type === "assistant.visible");
  assert.deepEqual(seqs(later.frames), upTo(6));
});
