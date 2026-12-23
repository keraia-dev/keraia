// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { DocumentView, claimObligations, documentState } from "@keraia/kernel/document";
import { calls, ended, planned, scene, test, text } from "./support.ts";

test("RUN-29 the choice is recorded with the session, survives a crash, and covers one plan", async () => {
  const before = await scene({ script: [{ steps: ["hang"] }] });
  const session = await before.create({ autoConfirmPlan: true });
  assert.equal(before.of("session.started")[0]!.data.autoConfirmPlan, true);
  await before.say(session, "Write.");
  await before.until(() => before.requests().length === 1);
  const root = before.crash();
  await before.abort(session);
  await before.rests(session, "paused", "user");
  await ended(before);

  const run = await scene({ root, script: [calls(planned("first?")), calls(planned("second?")), text("ok")] });
  await run.rests(session, "paused", "restart");
  assert.deepEqual([run.requests().length, run.of("plan.recorded").length], [0, 0], "nothing before a client has resumed");
  (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.rests(session, "paused", "plan_confirmation");
  const plans = run.of("plan.recorded").map(({ data }) => data.plan);
  assert.deepEqual(run.of("plan.confirmed").map(({ data, actor }) => [data, actor.kind]), [[{ plan: plans[0], auto: true }, "kernel"]]);
  assert.equal(plans.length, 2);
  await ended(run);
});

test("RUN-29 a session that goes on from this one does not inherit the choice, and neither does a branch", async () => {
  const run = await scene({ script: [text("Hello."), calls(planned()), calls(planned())] });
  const session = await run.create({ autoConfirmPlan: true });
  await run.say(session, "Hello.");
  await run.rests(session, "idle");
  const branch = (await run.client.call("branchSession", { params: { session }, body: { from: run.of("assistant.visible")[0]!.seq } })).ok().session;
  const next = (await run.client.call("createSession", { body: { document: "review", continues: session } })).ok().session;
  assert.deepEqual([branch.autoConfirmPlan, next.autoConfirmPlan], [false, false]);
  for (const one of [branch.session, next.session]) {
    await run.say(one, "Write.");
    await run.rests(one, "paused", "plan_confirmation");
  }
  assert.equal(run.of("plan.confirmed").length, 0);
  await ended(run);
});

test("RUN-29 without the choice the kernel confirms nothing", async () => {
  const run = await scene({ script: [calls(planned())] });
  const session = await run.create();
  assert.ok(!("autoConfirmPlan" in run.of("session.started")[0]!.data));
  await run.say(session, "Write.");
  await run.rests(session, "paused", "plan_confirmation");
  assert.equal(run.of("plan.confirmed").length, 0);
  await ended(run);
});

test("RUN-29 whoever reads the plan later signs it, once and as it is, and answers for the title of the document", async () => {
  const run = await scene({ script: [calls(planned()), text("ok")] });
  const session = await run.create({ autoConfirmPlan: true });
  await run.say(session, "Write.");
  await run.rests(session, "idle");
  const { plan } = run.of("plan.confirmed")[0]!.data;
  const owed = () => run.core.journal.read((state) => claimObligations(new DocumentView(state.of(documentState), session, () => undefined), []));
  assert.deepEqual(owed(), [{ code: "unsigned_plan", plan }]);
  const confirm = (body = {}) => run.client.call("confirmPlan", { params: { plan }, body });
  assert.equal((await confirm({ question: "Does it always help?" })).refused("plan_already_confirmed").details?.plan, plan, "the work goes on under it, so nobody changes it any more");
  const before = run.records.history.head.seq;
  assert.equal((await confirm()).ok().plan.plan, plan);
  assert.deepEqual(run.of("human.decided").map(({ actor, data }) => [actor.kind, data]), [["human", { decision: "sign_plan", plan }]]);
  assert.equal(run.records.history.head.seq, before + 1, "the agent is told nothing, and nothing begins anew");
  assert.deepEqual(owed(), []);
  assert.equal((await confirm()).refused("plan_already_confirmed").details?.plan, plan);
  await ended(run);
});
