// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { jcs } from "@keraia/kernel/core";
import { type Scene, type SceneOptions, PLAN, calls, ended, planned, said, scene, text, test } from "./support.ts";

async function proposed(more = [text("I begin."), text("Yes.")], options: SceneOptions = {}): Promise<{ run: Scene; session: string; plan: string }> {
  const run = await scene({ ...options, script: [calls(planned()), ...more] });
  const session = await run.create();
  await run.say(session, "Write.");
  await run.rests(session, "paused", "plan_confirmation");
  return { run, session, plan: run.of("plan.recorded")[0]!.data.plan };
}
const confirm = (run: Scene, plan: string, body = {}) => run.client.call("confirmPlan", { params: { plan }, body });
const outline = [{ section: "limits", title: "Limits" }];

test("RUN-07 the confirmation of a plan that a newer one has overtaken is refused with the newer one", async () => {
  const { run, session, plan } = await proposed([calls(planned("second?")), text("I begin.")]);
  // The answer with the second plan is on its way while the person looks at the first.
  const answer = run.seams.steps.hold("tool.end");
  await run.say(session, "Make it shorter.");
  await answer.reached;
  answer.release();
  await run.until(() => run.of("plan.recorded").length === 2);
  const late = await confirm(run, plan);
  const newest = run.of("plan.recorded")[1]!.data.plan;
  assert.equal(late.refused("plan_superseded").details?.plan, newest);
  assert.equal(run.of("plan.confirmed").length, 0);
  (await confirm(run, newest)).ok();
  await run.rests(session, "idle");
  await ended(run);
});

test("RUN-07 a confirmation that comes first wins, and the plan written meanwhile is not recorded", async () => {
  const { run, session, plan } = await proposed([calls(planned("second?")), text("I begin.")]);
  const answer = run.seams.steps.hold("tool.start");
  await run.say(session, "Make it shorter.");
  await answer.reached;
  (await confirm(run, plan)).ok();
  answer.release();
  await run.rests(session, "idle");
  assert.deepEqual(run.of("plan.recorded").map(({ data }) => data.plan), [plan]);
  assert.deepEqual(run.of("tool.denied").map(({ data }) => data.reason), ["plan_changed"]);
  await ended(run);
});

test("RUN-07 of two confirmations with different edits one is recorded, exactly as that person sent it", async () => {
  const { run, session, plan } = await proposed();
  const edits = [{ question: "Only German?" }, { question: "Only since 2020?", outline }];
  const answers = await Promise.all(edits.map((body) => confirm(run, plan, body)));
  const winner = answers.findIndex(({ status }) => status === 200);
  assert.deepEqual(answers.map(({ status }) => status).toSorted(), [200, 409]);
  const inForce = answers[winner]!.ok().plan;
  assert.equal(answers[1 - winner]!.refused("plan_already_confirmed").details?.plan, inForce.plan);

  const [, edited] = run.of("plan.recorded");
  const { question, scope, outline: sections } = edited!.data;
  assert.equal(jcs({ question, scope, outline: sections }), jcs({ ...PLAN, ...edits[winner] }));
  assert.deepEqual([edited!.actor.kind, edited!.data.version, run.of("plan.recorded").length], ["human", 2, 2]);
  assert.deepEqual([inForce.version, inForce.state, inForce.question, inForce.proposedBy.kind], [2, "confirmed", edits[winner]!.question, "human"]);
  assert.deepEqual(run.of("plan.confirmed").map(({ data }) => data), [{ plan: edited!.data.plan, auto: false }]);
  assert.equal(edited!.command!.key, run.of("plan.confirmed")[0]!.command!.key);

  await run.rests(session, "idle");
  assert.deepEqual([run.of("document.created").length, run.of("session.resumed").length, run.of("context.epoch_started").length], [1, 1, 2]);
  // The generator works by what was confirmed, and by nothing else.
  assert.match(run.requests()[1]!.system, new RegExp(edits[winner]!.question.replace("?", "\\?")));
  assert.doesNotMatch(`${run.requests()[1]!.system}${said(run.requests()[1]!)}`, /Does retrieval help/);
  await ended(run);
});

test("RUN-07 a second confirmation later is refused as well, and edits that change nothing make no version", async () => {
  const { run, session, plan } = await proposed();
  (await confirm(run, plan, { question: PLAN.question })).ok();
  await run.rests(session, "idle");
  assert.equal(run.of("plan.recorded").length, 1);
  assert.equal((await confirm(run, plan)).refused("plan_already_confirmed").details?.plan, plan);
  assert.equal((await confirm(run, plan, { question: "Else?" })).refused("plan_already_confirmed").details?.plan, plan);
  (await confirm(run, "01J00000000000000000000000")).refused("not_found");
  assert.deepEqual([run.of("plan.confirmed").length, run.of("human.decided").length], [1, 0]);
  await ended(run);
});

test("RUN-07 where the policy wants a signature under the plan, the confirmation is one", async () => {
  const { run, session, plan } = await proposed(undefined, { policy: (policy) => ({ ...policy, human: { ...policy.human, sign_plan: true } }) });
  (await confirm(run, plan, { question: "Else?" })).ok();
  await run.rests(session, "idle");
  const [signed] = run.of("human.decided");
  assert.deepEqual(signed!.data, { decision: "sign_plan", plan: run.of("plan.recorded")[1]!.data.plan });
  assert.equal(signed!.command!.key, run.of("plan.confirmed")[0]!.command!.key);
  await ended(run);
});

test("RUN-07 a plan with two sections of one name is not confirmed", async () => {
  const { run, session, plan } = await proposed();
  (await confirm(run, plan, { outline: [...outline, ...outline] })).refused("invalid_request");
  await run.rests(session, "paused", "plan_confirmation");
  assert.equal(run.of("plan.confirmed").length, 0);
  await ended(run);
});

test("RUN-07 two branches of a document can each confirm a plan, and there is one document", async () => {
  // One slug has one line of sessions, and only a branch of it can reach a second first confirmation. So two plans never
  // ask for the same new document, and `slug_taken` has nothing to answer.
  const { run, session, plan } = await proposed([text("I begin."), calls(planned("other?")), text("I begin.")]);
  const from = run.of("session.paused")[0]!.seq;
  const branch = (await run.client.call("branchSession", { params: { session }, body: { from } })).ok().session.session;
  (await confirm(run, plan)).ok();
  await run.rests(session, "idle");
  await run.say(branch, "Another plan, please.");
  await run.rests(branch, "paused", "plan_confirmation");
  (await confirm(run, run.of("plan.recorded").at(-1)!.data.plan)).ok();
  await run.rests(branch, "idle");
  assert.equal(run.of("plan.confirmed").length, 2);
  assert.equal(run.of("document.created").length, 1);
  await ended(run);
});
