// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { READY, STATEMENT, calls, ended, planned, said, scene, text, wrote, test } from "./support.ts";

test("RUN-10 a plan is confirmed while the answer streams: none of its calls runs, and a new epoch begins", async () => {
  const run = await scene({ script: [calls(planned()), calls(["find", { query: "x" }], wrote(STATEMENT)), text("I begin.")] });
  const session = await run.create();
  await run.say(session, "Write.");
  await run.rests(session, "paused", "plan_confirmation");
  const streaming = run.models.hold("gen");
  await run.say(session, "Hurry.");
  await streaming.reached;
  await run.confirm();
  assert.ok(run.of("plan.confirmed").length === 1 && run.of("context.epoch_started").length === 1, "recorded at once, and the epoch waits");
  streaming.release();
  await run.rests(session, "idle");
  assert.deepEqual(run.of("tool.denied").map(({ data }) => data.reason), ["plan_changed", "plan_changed"]);
  assert.deepEqual([run.tools.ran, run.of("claim.asserted")], [[], []]);
  assert.deepEqual(run.of("context.epoch_started").map(({ data }) => data.reason), ["session_started", "plan_changed"]);
  const last = run.requests().at(-1)!;
  assert.match(last.system, /# Plan, confirmed/);
  assert.ok(!last.messages.some(({ role }) => role === "assistant"), "nothing of the old epoch");
  await ended(run);
});

test("RUN-10 the call that runs ends, those behind it are refused, and the document stays", async () => {
  const run = await scene({ script: [...READY, calls(wrote(STATEMENT), planned("another?")), calls(["find", { query: "x" }], wrote("Another line.")), text("I begin.")] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.rests(session, "paused", "plan_confirmation");
  const running = run.tools.hold("find");
  await run.say(session, "Hurry.");
  await running.reached;
  await run.confirm();
  running.release();
  await run.rests(session, "idle");
  assert.deepEqual(run.tools.ran.map(({ tool }) => tool), ["find"]);
  assert.equal(run.of("tool.completed").at(-1)!.data.invocation, run.of("tool.called").at(-2)!.data.invocation);
  assert.deepEqual(run.of("tool.denied").map(({ data }) => data.reason), ["plan_changed"]);
  assert.equal(run.of("claim.asserted").length, 2);
  const [digest] = said(run.requests().at(-1)!);
  assert.match(digest!, /Question: another\?[\s\S]*## results\n- c:[0-9a-z]{5} /);
  await ended(run);
});
