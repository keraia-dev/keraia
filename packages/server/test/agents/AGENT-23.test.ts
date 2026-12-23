// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type FauxScript, askClient, clientVersion, paidWith } from "@keraia/providers";
import { account, claudeSays, codexSays, programs } from "../settings/programs.ts";
import { CLAUDE, CODEX, assertAbsent, computer, room, stage, test, testOnMac } from "../settings/support.ts";

const KEYS = { ANTHROPIC_API_KEY: "sk-ant-api03-canary-of-a-key", OPENAI_API_KEY: "sk-proj-canary-of-a-key" };
const words = (): FauxScript => Array.from({ length: 6 }, () => ({ steps: [{ text: "ok" }] }));

testOnMac("AGENT-23 a key in the environment does not reach a client that a person checks, and is in no answer", async () => {
  const has = programs();
  const one = await room({ world: { ...computer(), env: { ...has.env, ...KEYS }, askClient, clientVersion, paidWith } });
  has.put("claude", `env > "${join(has.home, ".claude", "env")}"`, claudeSays("claude.ai"));
  has.put("codex", `env > "${join(has.home, ".codex", "env")}"`, ...codexSays(account("chatgpt")));
  const said: unknown[] = [];
  for (const [service, folder] of [["claude-agent", ".claude"], ["codex", ".codex"]] as const) {
    const { service: view } = (await one.client.call("askService", { params: { service }, body: {} })).ok();
    assert.deepEqual([view.state, view.pays], ["ready", "plan"], service);
    said.push(view, readFileSync(join(has.home, folder, "env"), "utf8"));
  }
  assertAbsent(Object.values(KEYS), said, one.seams.log.entries, one.events());
});

test("AGENT-23 a client that is signed in with a key gets no prompt before a person has seen that, whichever client it is", async () => {
  for (const [choice, client, entry] of [[CLAUDE, "claude-cli", "claude-agent"], [CODEX, "codex-cli", "codex"]] as const) {
    const world = computer({ clients: { [client]: { state: "ready", pays: "per_token" } } });
    const one = await stage({ world, models: { [entry]: words() } });
    await one.choose({ generator: choice });
    const session = await one.create();
    await one.say(session, "Go.");
    await one.rests(session, "paused", "provider_error");
    assert.equal(one.models.requests(entry).length, 0, "nothing was sent");
    // To go on is no answer to that, and to look at the settings changes nothing.
    assert.equal((await one.settings()).setup.entries[0]!.pays, "per_token");
    (await one.client.call("resumeSession", { params: { session } as never })).ok();
    await one.rests(session, "paused", "provider_error");
    assert.equal(one.models.requests(entry).length, 0);

    assert.equal((await one.client.call("askService", { params: { service: entry }, body: {} })).ok().service.pays, "per_token");
    (await one.client.call("resumeSession", { params: { session } as never })).ok();
    await one.rests(session, "idle");
    assert.ok(one.models.requests(entry).length > 0);
  }
}, 4);
