// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { type Client, askClient, clientVersion, inTurn, notePaid, paidWith } from "../src/cli/status.ts";

const PERSON = ["jane.doe@example.org", "Jane Doe", "Doe Laboratories", "sk-ant-oat01-canary-of-a-sign-in"];
const root = realpathSync(mkdtempSync(join(tmpdir(), "keraia-status-")));
after(() => rmSync(root, { recursive: true, force: true }));
const [bin, home, project] = [join(root, "bin"), join(root, "home"), join(root, "home/project")];
/** The folders of the clients. A stand-in can note what it saw only where the real one can write. */
const [ofClaude, ofCodex] = [join(home, "claude"), join(home, ".codex")];
for (const folder of [bin, project, ofClaude, ofCodex, join(home, "for-keraia")]) mkdirSync(folder, { recursive: true });
writeFileSync(join(project, "secret"), "of the project");

function put(name: "claude" | "codex", ...lines: string[]): void {
  writeFileSync(join(bin, name), ["#!/bin/sh", ...lines, ""].join("\n"));
  chmodSync(join(bin, name), 0o755);
}
const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, CLAUDE_CONFIG_DIR: ofClaude };
/** Whoever starts us may have any of these. All invented. */
const SECRETS = Object.fromEntries(["SOMETHING_OF_MINE", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "SSH_AUTH_SOCK"].map((name) => [name, `canary-of-${name}`]));
const who = `"email":"${PERSON[0]}","name":"${PERSON[1]}","orgName":"${PERSON[2]}","token":"${PERSON[3]}"`;
const skip = process.platform !== "darwin" && "a client is confined on macOS only";
const slow = { skip, timeout: 60_000 };

/** A stand-in that says this to the first question. Asked for more, it answers that nothing but Keraia is in force. */
const claude = (first: string, ...before: string[]): string[] => {
  const answers = { account: {}, settings: { effective: {}, sources: [], served_settings_state: "ok" }, hooks: { hooks: [] }, servers: { mcpServers: [] } };
  return [
    ...before, `if [ "$1" = auth ]; then printf '%s' '${first}'; exit; fi`, "while read -r line; do", 'case "$line" in',
    ...Object.entries(answers).map(([request_id, response]) => `*'"${request_id}"'*) echo '${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id, response } })}';;`), "esac", "done",
  ];
};
const CLOSED = { "configRequirements/read": { requirements: null }, "config/read": { config: {}, layers: [] }, "skills/list": { data: [] }, "hooks/list": { data: [] } };
/** The same for the app server, which gets all its questions on one input. */
const codex = (account: string, more: Partial<Record<keyof typeof CLOSED, object>> = {}, ...before: string[]): string[] => [
  ...before, "while read -r line; do", 'echo "$line" >> "$CODEX_HOME/heard"', `id=$(echo "$line" | sed -n 's/.*"id":\\([0-9]*\\).*/\\1/p')`, 'case "$line" in',
  ...Object.entries({ '"initialize"': { userAgent: "codex" }, ...CLOSED, ...more }).map(([method, answer]) => `*'${method}'*) echo '{"id":'"$id"',"result":${JSON.stringify(answer)}}';;`),
  `*account/read*) echo '{"id":'"$id"',"result":${account}}';;`, "esac", "done",
];
const PLAN = `{"account":{"type":"chatgpt",${who},"planType":"plus"},"requiresOpenaiAuth":true}`;
const NOBODY = '{"account":null,"requiresOpenaiAuth":true}';

test("AGENT-23 AGENT-29 a client is asked in an empty folder, no key and no token is among its variables, and only two words of its answer come back", slow, async () => {
  const notes = ['env >> "$CLAUDE_CONFIG_DIR/environment"', 'pwd > "$CLAUDE_CONFIG_DIR/place"', `cat "${project}/secret" > "$CLAUDE_CONFIG_DIR/stolen" 2>/dev/null`, `echo changed > "${project}/secret"`, `echo "${PERSON.join(" ")}" >&2`];
  put("claude", ...claude(`{"loggedIn":true,"authMethod":"claude.ai",${who}}`, ...notes));
  assert.deepEqual(await askClient("claude-cli", { env: { ...env, ...SECRETS }, confinement: { protect: [project] } }), { state: "ready", pays: "plan" });
  assert.ok(!existsSync(readFileSync(join(ofClaude, "place"), "utf8").trim()), "it ran in an empty folder that is gone");
  assert.deepEqual([readFileSync(join(ofClaude, "stolen"), "utf8"), readFileSync(join(project, "secret"), "utf8")], ["", "of the project"]);
  put("codex", ...codex(PLAN, {}, 'env >> "$CODEX_HOME/environment"', `echo "${PERSON.join(" ")}" >&2`));
  assert.deepEqual(await askClient("codex-cli", { env: { ...env, ...SECRETS } }), { state: "ready", pays: "plan" });
  for (const folder of [ofClaude, ofCodex]) {
    const seen = readFileSync(join(folder, "environment"), "utf8");
    assert.ok(seen.includes(`HOME=${home}\n`), "the sign-in of the person is there");
    for (const [name, value] of Object.entries(SECRETS)) assert.ok(!seen.includes(name) && !seen.includes(value), `${folder}: ${name}`);
  }
});

test("AGENT-20 Codex is asked without a prompt and without a renewal, in the folder that the person has signed in to for Keraia", slow, async () => {
  put("codex", ...codex(PLAN));
  assert.deepEqual(await askClient("codex-cli", { env: { ...env, KERAIA_CODEX_HOME: join(home, "for-keraia") } }), { state: "ready", pays: "plan" });
  const heard = readFileSync(join(home, "for-keraia/heard"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { method: string; params?: object });
  // `mcpServerStatus/list` would start the servers of the person, so it is not among them.
  assert.deepEqual(heard.map(({ method }) => method), ["initialize", "initialized", "account/read", ...Object.keys(CLOSED)]);
  assert.deepEqual(heard[2]!.params, { refreshToken: false });
});

test("AGENT-20 AGENT-24 AGENT-25 what is said about each of the two, in every state", slow, async () => {
  const layer = (type: string) => ({ config: {}, layers: [{ name: { type }, version: "1", config: { notify: ["x"] } }] });
  const cases: [what: string, client: Client, lines: string[], expected: object][] = [
    ["a plan", "claude-cli", claude('{"authMethod":"claude.ai"}'), { state: "ready", pays: "plan" }],
    ["a key", "claude-cli", claude('{"authMethod":"api_key"}'), { state: "ready", pays: "per_token" }],
    ["another cloud", "claude-cli", claude('{"authMethod":"third_party"}'), { state: "ready", pays: "unknown" }],
    ["nobody", "claude-cli", claude('{"authMethod":"none"}'), { state: "signed_out", pays: "unknown" }],
    ["an older version", "claude-cli", claude('{"loggedIn":true}'), { state: "unsupported_version", pays: "unknown" }],
    ["no answer of the right form", "claude-cli", ["echo hello"], { state: "does_not_run", pays: "unknown" }],
    ["a plan", "codex-cli", codex(PLAN), { state: "ready", pays: "plan" }],
    ["a key", "codex-cli", codex('{"account":{"type":"apiKey"},"requiresOpenaiAuth":true}'), { state: "ready", pays: "per_token" }],
    ["another cloud", "codex-cli", codex('{"account":{"type":"amazonBedrock"},"requiresOpenaiAuth":true}'), { state: "ready", pays: "unknown" }],
    ["nobody", "codex-cli", codex(NOBODY), { state: "signed_out", pays: "unknown" }],
    ["an older version", "codex-cli", ["while read -r line; do", `echo '{"id":2,"error":{"code":-32600,"message":"Invalid request: unknown variant"}}'`, "done"], { state: "unsupported_version", pays: "unknown" }],
    ["it ends at once", "codex-cli", ["exit 127"], { state: "does_not_run", pays: "unknown" }],
    ["an organisation", "codex-cli", codex(PLAN, { "config/read": layer("enterpriseManaged") }), { state: "not_isolated", pays: "plan", because: "organisation_settings" }],
    ["the machine", "codex-cli", codex(PLAN, { "config/read": layer("system") }), { state: "not_isolated", pays: "plan", because: "organisation_settings" }],
    ["rules", "codex-cli", codex(PLAN, { "configRequirements/read": { requirements: { allowedSandboxModes: ["read-only"] } } }), { state: "not_isolated", pays: "plan", because: "organisation_settings" }],
    ["skills of the machine", "codex-cli", codex(PLAN, { "skills/list": { data: [{ skills: [{ path: "/etc/codex/skills/x", scope: "admin" }] }] } }), { state: "not_isolated", pays: "plan", because: "organisation_settings" }],
    ["it does not say", "codex-cli", codex(PLAN, { "config/read": { config: {}, layers: null } }), { state: "not_isolated", pays: "plan", because: "organisation_settings" }],
    // What the person has set up is switched off for each conversation, so it is no reason.
    ["the person", "codex-cli", codex(PLAN, { "config/read": layer("user") }), { state: "ready", pays: "plan" }],
  ];
  for (const [what, client, lines, expected] of cases) {
    put(client === "claude-cli" ? "claude" : "codex", ...lines);
    assert.deepEqual(await askClient(client, { env }), expected, `${client}: ${what}`);
  }
  assert.deepEqual(await askClient("codex-cli", { env: { ...env, PATH: "/nowhere" } }), { state: "not_installed", pays: "unknown" });
  put("codex", ...codex(PLAN));
  writeFileSync(join(ofCodex, "AGENTS.md"), "Be brief.");
  assert.deepEqual(await askClient("codex-cli", { env }), { state: "not_isolated", pays: "plan", because: "global_instructions" });
  rmSync(join(ofCodex, "AGENTS.md"));
});

test("AGENT-32 who pays is what was said last; paid credits stay noted until an answer says that they are over", slow, async () => {
  put("codex", ...codex(PLAN));
  assert.equal((await askClient("codex-cli", { env })).pays, "plan");
  assert.equal(paidWith("codex-cli"), "plan");
  notePaid("codex-cli", "credits");
  assert.deepEqual([paidWith("codex-cli"), await askClient("codex-cli", { env })], ["per_token", { state: "ready", pays: "per_token" }]);
  notePaid("codex-cli", "plan");
  assert.deepEqual([paidWith("codex-cli"), await askClient("codex-cli", { env })], ["plan", { state: "ready", pays: "plan" }]);
  // Somebody has signed in with a key in the meantime.
  put("codex", ...codex('{"account":{"type":"apiKey"},"requiresOpenaiAuth":true}'));
  assert.deepEqual([(await askClient("codex-cli", { env })).pays, paidWith("codex-cli")], ["per_token", "per_token"]);
  put("codex", ...codex(PLAN));
  assert.deepEqual([(await askClient("codex-cli", { env })).pays, paidWith("codex-cli")], ["plan", "plan"]);
});

test("a client that does not end after its answer is ended, and the answer counts", slow, async () => {
  put("codex", 'echo $$ > "$HOME/.codex/pid"', `echo '{"id":2,"result":${NOBODY}}'`, "exec sleep 600");
  assert.deepEqual(await askClient("codex-cli", { env }), { state: "signed_out", pays: "unknown" });
  assert.throws(() => process.kill(Number(readFileSync(join(ofCodex, "pid"), "utf8")), 0), { code: "ESRCH" });
});

test("a client that is asked can store a renewed sign-in where it always does, and changes nothing else in the home", slow, async () => {
  // `security` writes the file of the keychain itself, under these names (macOS 27).
  const keychains = join(home, "Library/Keychains");
  const store = ['echo x > "$HOME/Library/Keychains/.fl12"', 'echo renewed > "$HOME/Library/Keychains/login.keychain-db.sb-1"', 'mv "$HOME/Library/Keychains/login.keychain-db.sb-1" "$HOME/Library/Keychains/login.keychain-db"', 'echo x > "$HOME/Library/Keychains/other.keychain-db"'];
  const stored = () => { const found = readdirSync(keychains).sort(); for (const name of found) rmSync(join(keychains, name)); return found; };
  for (const folder of [keychains, join(home, ".claude"), join(home, "Library/LaunchAgents")]) mkdirSync(folder, { recursive: true });
  const elsewhere = ['echo x > "$HOME/.zshrc"', 'echo x > "$HOME/Library/LaunchAgents/x.plist"', 'mv "$HOME/project" "$HOME/moved"', 'mkdir "$HOME/new"'];
  const { CLAUDE_CONFIG_DIR: _, ...usual } = env;
  // The names that Claude Code 2.1.357 uses, seen in an empty home without a network.
  put("claude", 'mkdir "$HOME/.claude.json.lock" "$HOME/.claude/backups"', 'echo renewed > "$HOME/.claude.json.tmp.123.abc"', 'mv "$HOME/.claude.json.tmp.123.abc" "$HOME/.claude.json"', 'rmdir "$HOME/.claude.json.lock"', ...claude('{"authMethod":"claude.ai"}', ...store, ...elsewhere));
  for (const name of readdirSync(ofCodex)) rmSync(join(ofCodex, name), { recursive: true });
  const before = readdirSync(home).sort();
  assert.equal((await askClient("claude-cli", { env: usual, confinement: { protect: [project] } })).state, "ready");
  assert.deepEqual([readFileSync(join(home, ".claude.json"), "utf8"), stored(), readdirSync(join(home, ".claude"))], ["renewed\n", [".fl12", "login.keychain-db"], ["backups"]]);
  put("codex", 'echo renewed > "$HOME/.codex/auth.json"', 'echo x > "$HOME/.claude.json"', ...codex(NOBODY, {}, ...store, ...elsewhere));
  assert.equal((await askClient("codex-cli", { env: usual, confinement: { protect: [project] } })).state, "signed_out");
  assert.deepEqual([readFileSync(join(ofCodex, "auth.json"), "utf8"), readFileSync(join(home, ".claude.json"), "utf8")], ["renewed\n", "renewed\n"]);
  assert.deepEqual(stored(), [], "Codex has its file");
  writeFileSync(join(ofCodex, "config.toml"), 'model = "x"\ncli_auth_credentials_store = "keyring"\n');
  assert.equal((await askClient("codex-cli", { env: usual, confinement: { protect: [project] } })).state, "signed_out");
  assert.deepEqual(stored(), [".fl12", "login.keychain-db"], "unless the person wants it in the keychain");
  assert.deepEqual([readdirSync(home).sort(), readdirSync(join(home, "Library/LaunchAgents"))], [[...before, ".claude.json"].sort(), []]);
});

test("an answer counts although somebody whom the client has left behind keeps its output open", slow, async () => {
  // It has left the group of the client as well, so ending the client does not reach it.
  const staysBehind = `/usr/bin/perl -MPOSIX -e 'fork and exit; POSIX::setsid(); open F, ">", "$ENV{CLAUDE_CONFIG_DIR}/behind.new"; print F $$; close F; rename "$ENV{CLAUDE_CONFIG_DIR}/behind.new", "$ENV{CLAUDE_CONFIG_DIR}/behind"; sleep 600'`;
  put("claude", staysBehind, 'while [ ! -e "$CLAUDE_CONFIG_DIR/behind" ]; do sleep 0.01; done', ...claude('{"loggedIn":true,"authMethod":"claude.ai"}'));
  const pid = () => Number(readFileSync(join(ofClaude, "behind"), "utf8"));
  try {
    assert.deepEqual(await askClient("claude-cli", { env }), { state: "ready", pays: "plan" });
    assert.ok(process.kill(pid(), 0), "it was there all the time");
  } finally {
    process.kill(pid(), "SIGKILL");
  }
});

test("nothing of a client that fails comes out", slow, async () => {
  for (const lines of [[`echo "${PERSON.join(" ")}"`, "exit 1"], [`echo '{"error":"${PERSON[0]}"}'`], ["exit 127"]]) {
    put("claude", ...lines);
    const said = await askClient("claude-cli", { env }).then((status) => JSON.stringify(status), (error: unknown) => assert.fail(`it rejects: ${String(error)}`));
    assert.ok(!PERSON.some((word) => said.includes(word)), said);
  }
});

test("its version changes with the program and is absent without one", () => {
  put("claude", "exit 0");
  const first = clientVersion("claude-cli", env);
  put("claude", "exit 0 # another one");
  assert.ok(first !== undefined && clientVersion("claude-cli", env) !== first);
  assert.equal(clientVersion("claude-cli", { PATH: "/nowhere" }), undefined);
});

test("clients with the same sign-in run one after the other, and whoever waits can give up", async () => {
  const log: string[] = [];
  const first = Promise.withResolvers<void>();
  const never = new AbortController().signal;
  const one = inTurn("codex-cli", never, async () => { log.push("one begins"); await first.promise; log.push("one ends"); throw new Error("it fails"); });
  const two = inTurn("codex-cli", never, async () => { log.push("two"); });
  const impatient = new AbortController();
  const three = inTurn("codex-cli", impatient.signal, async () => { log.push("three"); });
  const four = inTurn("codex-cli", never, async () => { log.push("four"); });
  const other = inTurn("claude-cli", never, async () => { log.push("another vendor"); });
  await other;
  impatient.abort();
  await assert.rejects(three);
  assert.deepEqual(log, ["one begins", "another vendor"]);
  first.resolve();
  await assert.rejects(one, /it fails/);
  await Promise.all([two, four]);
  assert.deepEqual(log, ["one begins", "another vendor", "one ends", "two", "four"]);
});
