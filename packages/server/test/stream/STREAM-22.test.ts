// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { type Bench, SESSION, ScriptedLedger, bench, calls, settle, textOf, ulid, upTo } from "./bench.ts";
import { seeded } from "./random.ts";
import { everySample, recordSamples } from "./samples.ts";

type Reader = ReturnType<Bench["open"]>;
const bare = (reader: Reader) => reader.ledger.map(({ id, data: { affected, ...data } }) => ({ id, data }));

for (let seed = 1; seed <= 8; seed++) {
  test(`STREAM-22 clients that come at different times, lag or reconnect see the same events (seed ${seed})`, async () => {
    const random = seeded(seed);
    const { ledger, feed, seams, open, blobs } = bench({ ledger: new ScriptedLedger(), limits: { bufferedFrames: 4 + random(20) } });
    const first = open();
    const drafts = everySample(blobs);
    const call = ulid(700);
    const said = "Dense retrieval wins.";

    let [late, moving]: Reader[] = [];
    const parts: Reader[] = [];
    const steps = [...drafts.keys()];
    for (const step of steps) {
      recordSamples(ledger, [drafts[step]!]);
      if (step === 20) late = open();
      if (step === 30) ledger.record(calls.start(call));
      if (step > 30 && step - 31 < said.length) feed.text({ session: SESSION, call, attempt: 1, text: said[step - 31]! });
      if (random(3) === 0) seams.clock.advance(50);
      if (random(4) === 0) await settle(1);
      if (random(8) === 0) {
        // It leaves in the middle of whatever was there and goes on from its last cursor.
        const last: string | undefined = moving?.ledger.at(-1)?.id ?? parts.at(-1)?.ledger.at(-1)?.id;
        if (moving) { parts.push(moving); moving.close(); }
        moving = open(last ?? "start");
        for (let frames = random(30); frames > 0 && !(moving.frames.at(-1)?.event === "status"); frames--) await moving.next();
      }
    }
    seams.clock.advance(50);
    await settle();
    ledger.record(calls.end(call));
    const last = ledger.head.seq;
    parts.push(moving!);
    for (const reader of [first, late!, moving!]) if (reader.ledger.at(-1)?.data.seq !== last) await reader.until("ledger", ({ data }) => data.seq === last);
    const whole = bare(first);
    assert.deepEqual(whole.map(({ data }) => data.seq), upTo(last));
    assert.deepEqual(bare(late!), whole);
    assert.deepEqual(parts.flatMap(bare), whole);
    for (const reader of [first, late!]) assert.ok(["", said].includes(textOf(reader.frames, call)));
  });
}
