// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test, text } from "../sessions/support.ts";
import { duo } from "./support.ts";

test("AGENT-55 when the plan of the writer is used up, nobody takes over until a person says so", async () => {
  const run = await duo({ isWhole: true, script: [{ steps: [{ fail: "quota" }] }], colleague: [text("I go on where it stopped."), text("More.")] });
  const session = await run.create();
  await run.say(session, "Write about retrieval.");
  await run.rests(session, "paused", "provider_error");
  // Time alone changes nothing, and neither does another client that looks.
  for (let hour = 0; hour < 6; hour++) {
    run.seams.clock.advance(3_600_000);
    await run.quiet();
  }
  const shown = (await run.client.call("getSession", { params: { session } })).ok();
  assert.deepEqual([shown.state, shown.pausedFor], ["paused", "provider_error"]);
  assert.deepEqual([run.asked().length, run.of("session.started").length], [0, 1], "the colleague was ready, and nobody asked it");

  // The hand-over: a person names another writer for the same work.
  const next = await run.create({ continues: session, roles: { generator: "other" } });
  // The message that nobody has answered goes along.
  await run.rests(next, "idle");
  assert.equal(run.asked().length, 1);
  const [, started] = run.of("session.started");
  assert.deepEqual([started!.actor.kind, started!.data.continues?.session], ["human", session]);
  assert.equal(run.of("session.ended", session)[0]!.data.reason, "superseded");
});
