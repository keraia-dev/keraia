// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { STATEMENT, calls, ended, planned, said, scene, text, wrote, test } from "./support.ts";

for (const mode of ["queue", "steer"] as const) {
  test(`RUN-03 a message (${mode}) sets the session going while its plan waits, and nothing can be written yet`, async () => {
    const run = await scene({ script: [calls(planned("first?")), calls(wrote(STATEMENT), ["submit", {}], ["find", { query: "x" }]), calls(planned("second?")), text("done")] });
    const session = await run.create();
    await run.say(session, "Write.");
    await run.rests(session, "paused", "plan_confirmation");
    assert.deepEqual(await run.say(session, "only papers since 2020", mode).then(({ blockedBy }) => blockedBy), null);
    await run.rests(session, "paused", "plan_confirmation");

    assert.equal(said(run.requests()[1]!).at(-1), "only papers since 2020");
    assert.deepEqual(run.of("tool.denied").map(({ data }) => data.reason), ["plan_not_confirmed", "plan_not_confirmed"]);
    assert.deepEqual(run.tools.ran.map(({ tool }) => tool), ["find"]);
    const [first, second] = run.of("plan.recorded").map(({ data }) => data);
    assert.deepEqual([first!.version, second!.version, second!.question], [1, 2, "second?"]);
    // The older one is not on the screen any more.
    const refused = await run.client.call("confirmPlan", { params: { plan: first!.plan }, body: {} });
    assert.equal(refused.refused("plan_superseded").details?.plan, second!.plan);
    await run.confirm(second!.plan);
    await run.rests(session, "idle");
    await ended(run);
  });
}

test("RUN-03 the plan can still be confirmed when the talk about it has ended", async () => {
  const run = await scene({ script: [calls(planned()), text("Because it is one question."), text("I begin.")] });
  const session = await run.create();
  await run.say(session, "Write.");
  await run.rests(session, "paused", "plan_confirmation");
  await run.say(session, "Why only one section?");
  await run.rests(session, "idle");
  await run.confirm();
  await run.rests(session, "idle");
  assert.equal(run.requests().length, 3);
  assert.match(said(run.requests()[2]!).at(-1)!, /The plan is confirmed/);
  await ended(run);
});
