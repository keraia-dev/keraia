// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseConfig } from "@keraia/kernel/project";
import { askClient, clientVersion, paidWith } from "@keraia/providers";
import { redactorOf } from "../../src/http/redact.ts";
import { variableProblem } from "../../src/settings/keys.ts";
import { claudeSays, codexSays, account, programs } from "../settings/programs.ts";
import { assertAbsent, computer, room, test, testOnMac } from "../settings/support.ts";
import { keysOfProviders } from "../support/keys.ts";

const NAME = "CLAUDE_CODE_OAUTH_TOKEN";
const TOKEN = "sk-ant-oat01-canary-of-a-token";

/** An environment that notes every look at the token, also by whoever copies all of it. */
function watched(env: Record<string, string>): { env: Record<string, string>; reads(): number } {
  let reads = 0;
  const found = { ...env };
  Object.defineProperty(found, NAME, { enumerable: true, get() { reads += 1; return TOKEN; } });
  return { env: found, reads: () => reads };
}

testOnMac("AGENT-29 a token in the environment is neither read nor passed on, also while a person checks the client", async () => {
  const has = programs();
  const { env, reads } = watched(has.env);
  const one = await room({ world: { ...computer(), env, askClient, clientVersion, paidWith } });
  has.put("claude", `env > "${join(has.home, ".claude", "env")}"`, claudeSays("claude.ai"));
  has.put("codex", `env > "${join(has.home, ".codex", "env")}"`, ...codexSays(account("chatgpt")));
  const said: unknown[] = [];
  for (const service of ["claude-agent", "codex"]) said.push((await one.client.call("askService", { params: { service }, body: {} })).ok());
  said.push(await one.settings(), (await one.client.call("listServices")).ok());
  for (const folder of [".claude", ".codex"]) {
    const passed = readFileSync(join(has.home, folder, "env"), "utf8");
    assert.match(passed, /^PATH=/m);
    assertAbsent([TOKEN, NAME], passed);
  }
  assertAbsent([TOKEN], said, one.seams.log.entries, one.events());
  assert.equal(reads(), 0);
});

test("AGENT-29 nobody in the server looks for the token, and nobody can name it as a key", () => {
  assert.ok(!keysOfProviders().some(({ names }) => names.includes(NAME)));
  const { env, reads } = watched({});
  redactorOf(parseConfig({ project: { name: "x" }, models: { gen: { provider: "claude-cli", model: "claude-opus-5-6" } }, roles: { generator: "gen" } }), env)("a message");
  assert.equal(reads(), 0);
  assert.match(variableProblem(NAME)!, /sign-in of a client/);
});
