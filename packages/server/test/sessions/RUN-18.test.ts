// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import type { FauxTurn } from "@keraia/providers";
import { READY, always, calls, ended, scene, test, text } from "./support.ts";

const reasons = (run: Awaited<ReturnType<typeof scene>>) => run.of("context.epoch_started").map(({ data }) => data.reason);
const tooLong: FauxTurn = { steps: [{ fail: "invalid_request", status: 400, detail: "prompt is too long: 214000 tokens > 200000 maximum" }] };

test("RUN-18 where not even an empty epoch fits, the session pauses and names the sizes", async () => {
  // The rules alone need more than this.
  const run = await scene({ window: 1_000, script: always(calls(["find", { query: "x" }]), 20) });
  const session = await run.create();
  await run.say(session, "Go.");
  await run.rests(session, "paused", "context_too_small");
  assert.equal(run.requests().length, 0, "nothing was paid for");
  assert.equal(reasons(run).length, 1);
  const entry = run.seams.log.entries.find(({ code }) => code === "context_too_small")!;
  assert.ok(Number(entry.facts["tokens"]) > Number(entry.facts["window"]) && entry.facts["window"] === 1_000);
  // Going on is possible, and ends in the same place without a request.
  (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.rests(session, "paused", "context_too_small");
  assert.equal(run.requests().length, 0);
  await ended(run);
});

test("RUN-18 in a small window there is never an epoch without an answer in the one before", async () => {
  const run = await scene({ window: 4_000, script: [...READY, ...always(calls(["find", { query: "a long query ".repeat(40) }]), 6), text("Done.")] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.until(() => { const { pause } = run.record(session); return pause !== undefined || run.of("assistant.visible").length === 2; });
  await run.quiet();
  let answers = 0;
  for (const { type, data } of run.events()) {
    if (type === "model.responded" && data.outcome === "ok") answers += 1;
    if (type !== "context.epoch_started" || data.reason !== "size") continue;
    assert.ok(answers > 0, "an epoch for size needs something that it can leave out");
    answers = 0;
  }
  assert.ok(reasons(run).includes("size"));
  await ended(run);
});

test("RUN-18 a provider that always finds the request too long is asked twice", async () => {
  const run = await scene({ script: [...READY, calls(["find", { query: "x" }]), ...always(tooLong, 10)] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.rests(session, "paused", "context_too_small");
  assert.equal(run.requests().length, 5, "three that went well, one more, and one after the new epoch");
  assert.deepEqual(reasons(run), ["session_started", "plan_changed", "size"]);
  await ended(run);
});

test("RUN-18 also when the epoch had nothing in it", async () => {
  const run = await scene({ script: always(tooLong, 10) });
  const session = await run.create();
  await run.say(session, "Go.");
  await run.rests(session, "paused", "context_too_small");
  assert.equal(run.requests().length, 2);
  await ended(run);
});
