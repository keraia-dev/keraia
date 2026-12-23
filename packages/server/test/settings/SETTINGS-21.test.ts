// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import type { FauxScript } from "@keraia/providers";
import type { ModelError } from "@keraia/schema";
import { CLAUDE, FAUX, PLAIN, computer, stage, test } from "./support.ts";

const words = (): FauxScript => Array.from({ length: 6 }, () => ({ steps: [{ text: "ok" }] }));

test("SETTINGS-21 when the chosen model does not answer, the session pauses and no other model is asked", async () => {
  const reasons: ModelError[] = ["quota", "auth", "invalid_request", "content_policy"];
  for (const reason of reasons) {
    const toml = `${PLAIN}[models.gen]\n${FAUX}\nmodel = "gen-1"\n[models.spare]\n${FAUX}\nmodel = "spare-1"\n[roles]\ngenerator = "gen"\nauditor = "spare"\n`;
    const one = await stage({ toml, models: { gen: [{ steps: [{ fail: reason }] }], spare: words() } });
    const session = await one.create();
    await one.say(session, "Go.");
    await one.rests(session, "paused");
    const [, , , last] = one.events().slice(-4);
    assert.ok(last?.type === "session.paused", reason);
    assert.deepEqual([one.models.requests("gen").length, one.models.requests("spare").length], [1, 0], reason);
    assert.equal((await one.settings()).file.state, "in_force");
  }
});

test("SETTINGS-21 a client that paid with the plan and now would use a key gets no text, until a person has seen it", async () => {
  const world = computer({ clients: { "claude-cli": { state: "ready", pays: "plan" } } });
  const one = await stage({ world, models: { "claude-agent": words() } });
  const ask = async () => (await one.client.call("askService", { params: { service: "claude-agent" }, body: {} })).ok().service.pays;
  assert.equal(await ask(), "plan");
  await one.choose({ generator: CLAUDE });
  const session = await one.create();
  world.clients["claude-cli"]!.pays = "per_token";
  await one.say(session, "Go.");
  await one.rests(session, "paused", "provider_error");
  assert.deepEqual([one.models.requests("claude-agent").length, world.asked.length], [0, 2]);
  assert.equal((await one.settings()).setup.entries[0]!.pays, "per_token", "the person is told");
  // To press on is no answer to that.
  (await one.client.call("resumeSession", { params: { session } as never })).ok();
  await one.rests(session, "paused", "provider_error");
  assert.equal(one.models.requests("claude-agent").length, 0);

  assert.equal(await ask(), "per_token");
  (await one.client.call("resumeSession", { params: { session } as never })).ok();
  await one.rests(session, "idle");
  assert.ok(one.models.requests("claude-agent").length > 0);
}, 2);

test("SETTINGS-21 a client that nobody has asked is asked before its first call, without a prompt, and goes on only if the plan pays", async () => {
  for (const [pays, isSent] of [["plan", true], ["per_token", false], ["unknown", false]] as const) {
    const world = computer({ clients: { "claude-cli": { state: "ready", pays } } });
    const one = await stage({ world, models: { "claude-agent": words() } });
    await one.choose({ generator: CLAUDE });
    const session = await one.create();
    // Neither a choice nor a session starts a program.
    assert.deepEqual(world.asked, []);
    await one.say(session, "Go.");
    if (isSent) await one.rests(session, "idle");
    else await one.rests(session, "paused", "provider_error");
    assert.deepEqual([world.asked, one.models.requests("claude-agent").length > 0], [["claude-cli"], isSent], pays);
    assert.equal((await one.settings()).setup.entries[0]!.pays, pays, "the person is told");
  }
}, 2);

test("SETTINGS-21 what a person saw of a client that was signed out is no consent to what it pays with later", async () => {
  const world = computer({ clients: { "claude-cli": { state: "signed_out", pays: "unknown" } } });
  const one = await stage({ world, models: { "claude-agent": words() } });
  (await one.client.call("askService", { params: { service: "claude-agent" }, body: {} })).ok();
  await one.choose({ generator: CLAUDE });
  const session = await one.create();
  world.clients["claude-cli"] = { state: "ready", pays: "per_token" };
  await one.say(session, "Go.");
  await one.rests(session, "paused", "provider_error");
  assert.equal(one.models.requests("claude-agent").length, 0);
}, 1);

test("SETTINGS-21 an entry that is changed by hand and approved does not reach a session that is running with the old one", async () => {
  const toml = `${PLAIN}[models.gen]\n${FAUX}\nmodel = "gen-1"\n[roles]\ngenerator = "gen"\n`;
  const one = await stage({ toml, models: { gen: [{ steps: [{ call: "propose_plan", arguments: {} }] }, ...words()] } });
  const held = one.models.hold("gen");
  const session = await one.create();
  await one.say(session, "Go.");
  await held.reached;
  one.write(one.read().replace('"gen-1"', '"gen-2"'));
  await one.choose();
  held.release();
  await one.rests(session, "paused");
  assert.equal(one.models.requests("gen").length, 1, "the request that was on its way is the last");
}, 1);
