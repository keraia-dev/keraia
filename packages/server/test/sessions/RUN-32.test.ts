// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { ended, scene, test } from "./support.ts";

test("RUN-32 a branch has the models of the session it begins in, also when that one has ended", async () => {
  const run = await scene();
  const chosen = { generator: "other", extractor: "check" };
  const session = await run.create({ autoConfirmPlan: true, roles: chosen });
  await run.say(session, "Write.");
  await run.rests(session, "idle");
  const { seq: from } = run.records.history.head;
  const modelsOf = () => { const { generator, extractor } = run.of("session.started").at(-1)!.data.roles; return [generator, extractor].map((role) => role.method === "llm" ? role.model : role.method); };
  assert.deepEqual(modelsOf(), ["gen-2", "check-1"]);

  const branch = async () => { (await run.client.call("branchSession", { params: { session }, body: { from } })).ok(); };
  await branch();
  assert.deepEqual(modelsOf(), ["gen-2", "check-1"], "while it goes on");
  await run.create({ continues: session });
  assert.deepEqual(modelsOf(), ["gen-1", "none"], "a new session has the models of the settings");
  await run.create({ document: "other" });
  await branch();
  assert.deepEqual(modelsOf(), ["gen-2", "check-1"], "after its end");
  await ended(run);
});
