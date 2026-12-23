// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { calls, planned, text } from "../sessions/support.ts";
import { CLAUDE, computer, stage, test } from "../settings/support.ts";

test("AGENT-32 the answer that says that credits are used counts, and the next request waits until a person has seen it", async () => {
  const world = computer({ clients: { "claude-cli": { state: "ready", pays: "plan" } } });
  const one = await stage({ world, models: { "claude-agent": [calls(planned()), text("Done."), text("Done.")] } });
  await one.choose({ generator: CLAUDE });
  const held = one.models.hold("claude-agent");
  const session = await one.create();
  await one.say(session, "Go.");
  await held.reached;
  // With its answer the client says that the plan is used up, and that its vendor has gone on.
  world.clients["claude-cli"]!.credits = true;
  held.release();
  await one.rests(session, "paused", "provider_error");
  assert.ok(one.events().some(({ type }) => type === "plan.recorded"), "the answer was used");
  assert.equal(one.models.requests("claude-agent").length, 1);
  assert.equal((await one.settings()).setup.entries[0]!.pays, "per_token", "the person is told");
  assert.ok(!one.events().some(({ type }) => type === "config.recorded" || type === "human.decided") || one.decisions().length === 1, "nothing was chosen by itself");

  (await one.client.call("resumeSession", { params: { session } as never })).ok();
  await one.rests(session, "paused", "provider_error");
  assert.equal(one.models.requests("claude-agent").length, 1, "to press on is no answer to that");

  assert.equal((await one.client.call("askService", { params: { service: "claude-agent" }, body: {} })).ok().service.pays, "per_token");
  (await one.client.call("resumeSession", { params: { session } as never })).ok();
  await one.rests(session, "idle");
  assert.ok(one.models.requests("claude-agent").length > 1);
}, 2);
