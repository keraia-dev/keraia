// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { askClient, clientVersion, inTurn } from "../src/cli/status.ts";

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
const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, SOMETHING_OF_MINE: "kept", ANTHROPIC_API_KEY: "a-key-of-the-person", CLAUDE_CONFIG_DIR: ofClaude };
const who = `"email":"${PERSON[0]}","name":"${PERSON[1]}","orgName":"${PERSON[2]}","token":"${PERSON[3]}"`;
const skip = process.platform !== "darwin" && "a client is confined on macOS only";

test("a client is asked as the person would ask it, and only two words of its answer come back", { skip }, async () => {
  put("claude", 'cd "$CLAUDE_CONFIG_DIR"', "env > environment", 'echo "$OLDPWD" > place', `cat "${project}/secret" > stolen 2>/dev/null`, `echo changed > "${project}/secret"`, `echo '{"loggedIn":true,"authMethod":"claude.ai",${who}}'`, `echo "${PERSON.join(" ")}" >&2`);
  const status = await askClient("claude-cli", { env, confinement: { protect: [project] } });
  assert.deepEqual(status, { state: "ready", pays: "plan" });
  const seen = readFileSync(join(ofClaude, "environment"), "utf8").split("\n");
  // Nothing is taken from it: each of these may be the way the person signs in.
  for (const [name, value] of Object.entries(env)) assert.ok(seen.includes(`${name}=${value}`), name);
  assert.ok(!existsSync(readFileSync(join(ofClaude, "place"), "utf8").trim()), "it ran in an empty folder that is gone");
  assert.deepEqual([readFileSync(join(ofClaude, "stolen"), "utf8"), readFileSync(join(project, "secret"), "utf8")], ["", "of the project"]);
});

test("Codex is asked for the account without a renewal, in the folder that the person has signed in to for Keraia", { skip }, async () => {
  put("codex", 'cd "$CODEX_HOME"', "while read -r line; do", 'echo "$line" >> heard', 'case "$line" in', `*account/read*) echo '{"id":2,"result":{"account":{"type":"chatgpt",${who},"planType":"plus"},"requiresOpenaiAuth":true}}';;`, "esac", "done");
  assert.deepEqual(await askClient("codex-cli", { env: { ...env, KERAIA_CODEX_HOME: join(home, "for-keraia") } }), { state: "ready", pays: "plan" });
  const heard = readFileSync(join(home, "for-keraia/heard"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { method: string; params?: object });
  assert.deepEqual(heard.map(({ method }) => method), ["initialize", "initialized", "account/read"]);
  assert.deepEqual(heard[2]!.params, { refreshToken: false });
});

test("a client that does not end after its answer is ended, and the answer counts", { skip }, async () => {
  put("codex", 'echo $$ > "$HOME/.codex/pid"', `echo '{"id":2,"result":{"account":null,"requiresOpenaiAuth":true}}'`, "exec sleep 600");
  assert.deepEqual(await askClient("codex-cli", { env }), { state: "signed_out", pays: "unknown" });
  assert.throws(() => process.kill(Number(readFileSync(join(ofCodex, "pid"), "utf8")), 0), { code: "ESRCH" });
});

test("a client that is asked can store a renewed sign-in where it always does, and changes nothing else in the home", { skip }, async () => {
  // `security` writes the file of the keychain itself, under these names (macOS 27).
  const keychains = join(home, "Library/Keychains");
  const store = ['echo x > "$HOME/Library/Keychains/.fl12"', 'echo renewed > "$HOME/Library/Keychains/login.keychain-db.sb-1"', 'mv "$HOME/Library/Keychains/login.keychain-db.sb-1" "$HOME/Library/Keychains/login.keychain-db"', 'echo x > "$HOME/Library/Keychains/other.keychain-db"'];
  const stored = () => { const found = readdirSync(keychains).sort(); for (const name of found) rmSync(join(keychains, name)); return found; };
  for (const folder of [keychains, join(home, ".claude"), join(home, "Library/LaunchAgents")]) mkdirSync(folder, { recursive: true });
  const elsewhere = ['echo x > "$HOME/.zshrc"', 'echo x > "$HOME/Library/LaunchAgents/x.plist"', 'mv "$HOME/project" "$HOME/moved"', 'mkdir "$HOME/new"'];
  const { CLAUDE_CONFIG_DIR: _, ...usual } = env;
  // The names that Claude Code 2.1.357 uses, seen in an empty home without a network.
  put("claude", 'mkdir "$HOME/.claude.json.lock" "$HOME/.claude/backups"', 'echo renewed > "$HOME/.claude.json.tmp.123.abc"', 'mv "$HOME/.claude.json.tmp.123.abc" "$HOME/.claude.json"', 'rmdir "$HOME/.claude.json.lock"', ...store, ...elsewhere, `echo '{"authMethod":"claude.ai"}'`);
  const before = readdirSync(home).sort();
  assert.equal((await askClient("claude-cli", { env: usual, confinement: { protect: [project] } })).state, "ready");
  assert.deepEqual([readFileSync(join(home, ".claude.json"), "utf8"), stored(), readdirSync(join(home, ".claude"))], ["renewed\n", [".fl12", "login.keychain-db"], ["backups"]]);
  put("codex", 'echo renewed > "$HOME/.codex/auth.json"', 'echo x > "$HOME/.claude.json"', ...store, ...elsewhere, `echo '{"id":2,"result":{"account":null}}'`);
  assert.equal((await askClient("codex-cli", { env: usual, confinement: { protect: [project] } })).state, "signed_out");
  assert.deepEqual([readFileSync(join(ofCodex, "auth.json"), "utf8"), readFileSync(join(home, ".claude.json"), "utf8")], ["renewed\n", "renewed\n"]);
  assert.deepEqual(stored(), [], "Codex has its file");
  writeFileSync(join(ofCodex, "config.toml"), 'model = "x"\ncli_auth_credentials_store = "keyring"\n');
  assert.equal((await askClient("codex-cli", { env: usual, confinement: { protect: [project] } })).state, "signed_out");
  assert.deepEqual(stored(), [".fl12", "login.keychain-db"], "unless the person wants it in the keychain");
  assert.deepEqual([readdirSync(home).sort(), readdirSync(join(home, "Library/LaunchAgents"))], [[...before, ".claude.json"].sort(), []]);
});

test("nothing of a client that fails comes out", { skip }, async () => {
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
