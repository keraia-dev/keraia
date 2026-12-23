// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { STATEMENT, calls, ended, planned, said, scene, test, text, wrote } from "./support.ts";

test("with every other module as it is shipped, a session goes from the first message to the handed over document", async () => {
  const run = await scene({ isWhole: true, script: [
    calls(planned()),
    calls(["ws_write", { path: "notes.md", content: "Nothing yet.\n" }], ["find", { query: "retrieval" }]),
    calls(wrote(STATEMENT)),
    calls(["submit", {}]),
    text("Handed over."),
  ] });
  const session = await run.create();
  await run.say(session, "Write about retrieval.");
  await run.rests(session, "paused", "plan_confirmation");
  await run.confirm();
  await run.rests(session, "idle");
  assert.equal(run.of("document.submitted").length, 1);
  assert.deepEqual(run.of("tool.called").map(({ data }) => data.tool), ["propose_plan", "ws_write", "find", "write_section", "submit"]);
  assert.deepEqual([run.of("tool.completed").length, run.of("tool.denied").length, run.of("tool.failed").length], [5, 0, 0], said(run.requests().at(-1)!).join("\n"));
  assert.equal(run.of("workspace.written").length, 1);
  // What clients read is what the loop did.
  const seen = (await run.client.call("getSession", { params: { session } })).ok();
  assert.deepEqual([seen.state, seen.steps.used], ["idle", run.record(session).used]);
  await ended(run);
});
