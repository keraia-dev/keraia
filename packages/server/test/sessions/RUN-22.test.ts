// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { DocumentView, documentState } from "@keraia/kernel/document";
import { type Scene, READY, STATEMENT, calls, ended, scene, test, text, wrote } from "./support.ts";

const claimsOf = (run: Scene, session: string): number => run.read((state) => new DocumentView(state.of(documentState), session, () => undefined).claims.size);
const select = (run: Scene, branch: string, expected: string) => run.client.call("selectBranch", { params: { document: "review" }, body: { branch, expected } });

async function twoBranches(script: Parameters<typeof scene>[0]): Promise<{ run: Scene; first: string; second: string }> {
  const run = await scene(script);
  const first = await run.planned();
  const second = (await run.client.call("branchSession", { params: { session: first }, body: { from: run.records.history.head.seq } })).ok().session.session;
  return { run, first, second };
}

test("RUN-22 what a session writes while the branch is switched stays on its own branch", async () => {
  const { run, first, second } = await twoBranches({ script: [...READY, calls(wrote(STATEMENT)), calls(["submit", {}]), text("Done.")] });
  const writing = run.seams.steps.hold("tool.end");
  await run.say(first, "Write.");
  await writing.reached;
  const answer = (await select(run, second, first)).ok();
  assert.deepEqual([answer.changed, answer.document.branch, answer.document.state], [true, second, "draft"]);
  writing.release();
  await run.rests(first, "idle");
  assert.deepEqual([claimsOf(run, first), claimsOf(run, second)], [2, 0]);
  assert.ok(run.of("claim.asserted").every(({ session }) => session === first));
  // Only the document can be handed over.
  assert.deepEqual([run.of("tool.denied").map(({ data }) => data.reason), run.of("document.submitted").length], [["not_allowed"], 0]);
  const back = (await select(run, first, second)).ok();
  assert.equal(back.document.labels.authorial + back.document.labels.pending + back.document.labels.unverified, 2, JSON.stringify(back.document));
  assert.equal(run.of("document.branch_selected").length, 2);
  await ended(run);
});

test("RUN-22 of two clients that saw the same branch one switches, and the other learns which is active now", async () => {
  const { run, first, second } = await twoBranches({ script: [...READY] });
  const third = (await run.client.call("branchSession", { params: { session: first }, body: { from: run.of("assistant.visible")[0]!.seq } })).ok().session.session;
  const answers = await Promise.all([select(run, second, first), select(run, third, first)]);
  assert.deepEqual(answers.map(({ status }) => status).toSorted(), [200, 409]);
  const chosen = answers.find(({ status }) => status === 200)!.ok().document.branch;
  assert.equal(answers.find(({ status }) => status === 409)!.refused("branch_changed").details?.branch, chosen);
  assert.equal(run.of("document.branch_selected").length, 1);
  (await run.client.call("selectBranch", { params: { document: "nothing" }, body: { branch: first, expected: first } })).refused("not_found");
  (await select(run, "01J00000000000000000000000", chosen)).refused("not_found");
  await ended(run);
});

test("RUN-22 a session of the active branch that goes on stays its head", async () => {
  const { run, first, second } = await twoBranches({ script: [...READY] });
  (await select(run, second, first)).ok();
  const next = await run.create({ continues: second });
  // The branch is named by the session at its end now.
  assert.equal((await select(run, second, first)).ok().changed, false);
  assert.equal((await select(run, first, second)).refused("branch_changed").details?.branch, next);
  assert.equal((await select(run, first, next)).ok().document.branch, first);
  await ended(run);
});
