// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { type ClientStatus, askClient, clientVersion, paidWith } from "@keraia/providers";
import type { Service } from "../../src/contract/index.ts";
import { PERSON, account, claudeSays, codexSays, programs } from "./programs.ts";
import { CLAUDE, CODEX, PLAIN, type Room, assertAbsent, computer, room, stage, test, testOnMac } from "./support.ts";

const withPrograms = (env: Record<string, string>) => ({ ...computer(), env, askClient, clientVersion, paidWith });
const ask = async ({ client }: Room, service: string): Promise<Service> => (await client.call("askService", { params: { service }, body: {} })).ok().service;
const listed = async ({ client }: Room, service: string): Promise<Service> => (await client.call("listServices")).ok().services.find((one) => one.service === service)!;

testOnMac("SETTINGS-12 each state of an installed client is told, with what helps, and nothing of the person", async () => {
  const has = programs();
  const one = await room({ world: withPrograms(has.env) });
  const cases: [what: string, service: "claude-agent" | "codex", lines: string[], state: string, pays: string][] = [
    ["nobody is signed in", "claude-agent", [claudeSays("none"), "exit 1"], "signed_out", "unknown"], ["a plan", "claude-agent", [claudeSays("claude.ai")], "ready", "plan"],
    ["a key", "claude-agent", [claudeSays("api_key")], "ready", "per_token"], ["another cloud", "claude-agent", [claudeSays("third_party")], "ready", "unknown"],
    ["an old version", "claude-agent", [`echo '{"loggedIn":true,"email":"${PERSON[0]}"}'`], "unsupported_version", "unknown"], ["an error", "claude-agent", [`echo "${PERSON.join(" ")}"`, "exit 3"], "does_not_run", "unknown"],
    ["nobody is signed in", "codex", codexSays('{"account":null,"requiresOpenaiAuth":true}'), "signed_out", "unknown"], ["a plan", "codex", codexSays(account("chatgpt")), "ready", "plan"],
    ["a key", "codex", codexSays(account("apiKey")), "ready", "per_token"], ["another cloud", "codex", codexSays(account("amazonBedrock")), "ready", "unknown"],
    ["an error", "codex", ["exit 3"], "does_not_run", "unknown"], ["an old version", "codex", ["while read -r line; do", `echo '{"id":2,"error":{"code":-32601,"message":"${PERSON[0]}"}}'`, "done"], "unsupported_version", "unknown"],
  ];
  const said: unknown[] = [];
  for (const [what, service, lines, state, pays] of cases) {
    has.put(service === "codex" ? "codex" : "claude", ...lines, `# ${what}`);
    // Another program: nobody has asked this one yet.
    assert.equal((await listed(one, service)).state, "not_checked", `${service}: ${what}`);
    const answer = await ask(one, service);
    assert.deepEqual([answer.state, answer.pays, answer.askedAt !== undefined], [state, pays, state === "ready" || state === "signed_out"], `${service}: ${what}`);
    assert.deepEqual(Object.keys(answer.setUp), ["page", "command"]);
    said.push(answer, await listed(one, service));
    assert.equal((said.at(-1) as Service).state, state, "it holds until the program is another one");
  }
  // The only things a client was ever told to do. `-p` alone sends nothing: Claude is asked what is in force, and gets no prompt.
  const [questions, ...others] = [...new Set(has.starts())].sort();
  assert.deepEqual(others, ["claude auth status --json", "codex app-server"]);
  assert.match(questions!, /^claude -p --input-format stream-json .*--safe-mode .*--strict-mcp-config --tools  .*--no-session-persistence/);
  assertAbsent(PERSON, said, one.seams.log.entries, one.events());
});

test("SETTINGS-12 a client that would add something of its own is told with the reason, and with what helps", async () => {
  const world = computer({ clients: { "claude-cli": { state: "not_isolated", pays: "unknown" }, "codex-cli": { state: "not_isolated", pays: "unknown" } } });
  const one = await room({ world });
  const messageFor = async (service: "claude-agent" | "codex", because?: ClientStatus["because"]) => {
    const client = world.clients[service === "codex" ? "codex-cli" : "claude-cli"]!;
    if (because) client.because = because;
    else delete client.because;
    assert.equal((await ask(one, service)).state, "not_isolated");
    const { setup: { problems, needed }, consent } = await one.shown({ generator: service === "codex" ? CODEX : CLAUDE });
    assert.deepEqual([problems.length, problems[0]!.code, problems[0]!.blocks, needed, consent !== undefined], [1, "not_isolated", false, true, true]);
    // To sign in again would not help.
    assert.equal(problems[0]!.setUp, undefined);
    assert.match(problems[0]!.message, /Nothing was sent\.$/);
    return problems[0]!.message;
  };
  assert.match(await messageFor("claude-agent", "organisation_settings"), /^Your organisation manages Claude Agent .*API key/);
  assert.match(await messageFor("claude-agent", "client_adds_text"), /This version of Claude Agent adds something.*Update Keraia/);
  assert.match(await messageFor("claude-agent", "no_sandbox"), /cannot confine Claude Agent on this system/);
  assert.match(await messageFor("codex", "global_instructions"), /AGENTS\.md.*CODEX_HOME=~\/\.codex-keraia codex login.*KERAIA_CODEX_HOME/);
  assert.match(await messageFor("codex"), /API key/);
});

testOnMac("SETTINGS-12 a program that is missing, a dead link or signed out later", async () => {
  const has = programs();
  const one = await room({ world: withPrograms(has.env) });
  assert.equal((await ask(one, "claude-agent")).state, "not_installed");
  symlinkSync("/nowhere/claude", join(has.env["PATH"]!.split(":")[0]!, "claude"));
  assert.equal((await ask(one, "claude-agent")).state, "not_installed");
  has.remove("claude");
  const signedIn = join(has.home, "signed-in");
  has.put("claude", `if [ -e "${signedIn}" ]; then ${claudeSays("claude.ai")}; else ${claudeSays("none")}; fi`);
  // A file that looks like a sign-in says nothing.
  assert.equal((await ask(one, "claude-agent")).state, "signed_out");
  has.put("claude", claudeSays("claude.ai"));
  assert.equal((await ask(one, "claude-agent")).state, "ready");
  has.remove("claude");
  assert.equal((await listed(one, "claude-agent")).state, "not_installed");
});

testOnMac("SETTINGS-12 a client that hangs is ended after 15 seconds, with everything it has started", async () => {
  for (const [service, name] of [["claude-agent", "claude"], ["codex", "codex"]] as const) {
    const has = programs();
    const one = await room({ world: withPrograms(has.env) });
    const pids = join(has.home, `.${name}`, "pids");
    has.put(name, "sleep 600 &", `echo "$! $$" > "${pids}"`, "wait");
    const asking = ask(one, service);
    for (let left = 1_000; !(existsSync(pids) && readFileSync(pids, "utf8").endsWith("\n")); left--) { assert.ok(left > 0); await new Promise((resolve) => { setTimeout(resolve, 5); }); }
    one.seams.clock.advance(14_999);
    one.seams.clock.advance(1);
    assert.equal((await asking).state, "no_answer");
    // The answer does not wait for the end of the program, but the end comes.
    const isThere = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };
    const started = readFileSync(pids, "utf8").trim().split(" ").map(Number);
    for (let left = 1_000; started.some(isThere); left--) { assert.ok(left > 0, `${name} goes on`); await new Promise((resolve) => { setTimeout(resolve, 5); }); }
  }
});

test("SETTINGS-12 a client in any state can be chosen, and a session then says what is missing", async () => {
  const one = await stage({ models: {}, toml: PLAIN, world: computer({ clients: { "claude-cli": { state: "signed_out", pays: "unknown" } } }) });
  await one.client.call("askService", { params: { service: "claude-agent" }, body: {} });
  const { setup } = await one.choose({ generator: CLAUDE });
  assert.deepEqual(setup.problems.map(({ code, blocks }) => [code, blocks]), [["signed_out", false]]);
  assert.equal((await one.client.call("createSession", { body: { document: "review" } })).refused("not_configured").details!["setting"], "models.claude-agent");
});
