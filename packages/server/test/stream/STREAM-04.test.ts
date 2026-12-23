// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { SAMPLES, ulid as sampleId } from "../../../schema/test/samples.ts";
import { type Draft, at, bench, draft, seqs, upTo } from "./bench.ts";

test("STREAM-04 the events of one command arrive one by one, and a client that got only the first goes on behind it", async () => {
  const { ledger, open } = bench();
  const early = open();
  await early.until("status");
  const claim = SAMPLES["claim.asserted"][0]!;
  const target = { claim: claim.claim, version: 1 };
  const checks = upTo(15).map((n): Draft => draft("check.recorded", { check: sampleId(500 + n), target, code: "D-NUM", algorithm: "D-NUM@1", inputs: [], flags: [], verdict: "fail", reason: "number_missing" } as Draft<"check.recorded">["data"]));
  ledger.record(draft("claim.asserted", claim, { command: "write" }), ...checks);

  const first = await early.until("ledger");
  assert.equal(first.data.type, "claim.asserted");
  // Nothing in the frame of a claim may be read as "no check has failed".
  assert.deepEqual(Object.keys(first.data.data).filter((name) => /label|status|verdict|check/.test(name)), []);
  early.close();

  const again = open(first.id);
  await again.until("caught_up");
  assert.deepEqual(seqs(again.frames), upTo(18, 3));
  assert.ok(again.ledger.every(({ data }) => data.type === "check.recorded" && (data.data as { verdict: string }).verdict === "fail"));
  assert.equal(again.frames.findLast(({ event }) => event === "caught_up")!.event, "caught_up");
  assert.equal(at(ledger, 18), again.ledger.at(-1)!.id);
});
