// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { type EventType, EVENT_TYPES } from "@keraia/schema";
import { SAMPLES } from "../../../schema/test/samples.ts";
import { VIEWS, WITHHELD } from "../../src/stream/event-views.ts";
import { ScriptedLedger, bench, seqs, upTo } from "./bench.ts";
import { everySample, recordSamples } from "./samples.ts";

test("STREAM-08 every event of every type gives exactly one frame, live and in a replay, and both are the same", async () => {
  const { ledger, open, blobs, seams } = bench({ ledger: new ScriptedLedger() });
  const live = open();
  await live.until("status");
  recordSamples(ledger, everySample(blobs));
  const last = ledger.head.seq;
  await live.until("ledger", ({ data }) => data.seq === last);
  assert.deepEqual(seqs(live.frames), upTo(last));

  const replayed = open();
  await replayed.until("caught_up");
  assert.deepEqual(replayed.ledger, live.ledger.map((frame) => { const { affected, ...data } = frame.data; return { ...frame, data }; }));
  assert.deepEqual(new Set(ledger.events.map(({ type }) => type)), new Set(EVENT_TYPES), "a type without a sample");
  assert.deepEqual(new Set(live.ledger.filter(({ data }) => data.withheld).map(({ data }) => data.type)), new Set(["probe.recorded", "bibliography.recorded"]), "only what nobody may see is withheld");
  // The samples are no document that the kernel could label, and that is not what this is about.
  assert.deepEqual(new Set(seams.log.entries.map(({ code }) => code)), new Set(["labels_failed"]));
});

test("STREAM-08 a type of the ledger has a view or a decision to withhold it", () => {
  // The compiler says so, too: `VIEWS` has an entry for each member of `EventType`.
  assert.deepEqual(new Set(Object.keys(VIEWS)), new Set(EVENT_TYPES));
  assert.deepEqual(new Set(Object.keys(SAMPLES)), new Set(EVENT_TYPES));
  assert.ok(!(EVENT_TYPES as readonly string[]).includes(WITHHELD), "the name that stands for an unshown event must belong to no type");
  const decided: EventType[] = ["probe.recorded", "bibliography.recorded"];
  assert.deepEqual(EVENT_TYPES.filter((type) => VIEWS[type] === "private"), decided);
});
