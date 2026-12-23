// SPDX-License-Identifier: AGPL-3.0-only

// The whole way with the clients that people have: the installed Claude Code writes, the installed Codex answers it, and
// everything between them is the server as it is shipped. The vendors are on this machine (./clients.ts).

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ProjectConfig, Ulid } from "@keraia/schema";
import { PLAN, STATEMENT, ended, scene } from "../sessions/support.ts";
import { ADDRESSES, CLAUDE_MODEL, CODEX_MODEL, type Says, bothClients, missing } from "./clients.ts";

const QUESTION = "Does anything speak against this sentence?";
const ANSWER = "Nothing that I found. I have looked for other comparisons.";

const claude: Says = (request, nth) => {
  const claim = /\bc:[0-9a-hjkmnp-tv-z]{5}\b/.exec(request)?.[0] ?? "c:00000";
  return ([
    { call: "propose_plan", arguments: PLAN },
    { call: "ask_colleague", arguments: { purpose: "find", question: "Which systems should be compared?" } },
    { call: "write_section", arguments: { section: "results", title: "Results", body: STATEMENT } },
    { call: "ask_colleague", arguments: { purpose: "counter_evidence", question: QUESTION, claim } },
    { call: "submit", arguments: {} },
  ] as ReturnType<Says>[])[nth] ?? { text: "Handed over." };
};
const codex: Says = (_, nth) => ([
  { call: "find", arguments: { query: "retrieval" } }, { text: "Compare only published systems." },
  { call: "find", arguments: { query: "comparison of systems" } }, { text: ANSWER },
] as ReturnType<Says>[])[nth] ?? { text: "I have nothing to add." };

/** The words of every file below this folder. */
const wordsBelow = (folder: string): string => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1")).join("\n");

test("Claude writes and Codex answers it, from the question to submit, through both installed clients", { timeout: 580_000, skip: missing() }, async () => {
  await using clients = await bothClients({ claude, codex });
  const logins = clients.logins();
  const run = await scene({
    isWhole: true,
    wrap: (models) => ({ ...models, open: (name) => (name === "gen" ? clients.claude : name === "other" ? clients.codex : models.open(name)) }),
    settings: (config): ProjectConfig => ({
      ...config, roles: { ...config.roles, generator: "gen", colleague: "other" },
      models: { ...config.models, gen: { provider: "claude-cli", model: CLAUDE_MODEL }, other: { provider: "codex-cli", model: CODEX_MODEL } },
    }),
  });
  /** Real programs take real time, and the clock of the server stands still. */
  const rests = async (session: Ulid) => {
    const seen = async () => (await run.client.call("getSession", { params: { session } })).ok();
    let now = await seen();
    for (; now.state === "running"; now = await seen()) await new Promise((resolve) => { setTimeout(resolve, 100); });
    return [now.state, now.pausedFor];
  };
  const session = await run.create();
  await run.say(session, "Write about retrieval. Ask your colleague what speaks against it.");
  const story = () => run.events().map(({ type, data }) => `${type} ${JSON.stringify("error" in data ? data.error : "reason" in data ? data.reason : "tool" in data ? data.tool : "")}`).join("\n");
  assert.deepEqual(await rests(session), ["paused", "plan_confirmation"], story());
  await run.confirm();
  assert.deepEqual(await rests(session), ["idle", undefined], story());
  assert.equal(run.of("document.submitted").length, 1, story());

  // Who took part, by the model that answered.
  const models = (id: Ulid) => [...new Set(run.of("model.responded", id).map(({ data }) => (data.outcome === "ok" ? `${data.family} ${data.model}` : data.error)))];
  const talks = [...new Set(run.of("session.branched").map(({ session: id }) => id!))];
  assert.deepEqual([models(session), talks.map(models)], [[`anthropic/claude ${CLAUDE_MODEL}`], talks.map(() => [`openai/gpt ${CODEX_MODEL}`])]);
  assert.deepEqual(run.of("input.received").filter(({ data }) => data.origin === "agent").length, 2);

  // No tool of a client was offered, and none ran: whatever was called is ours, and the gate has let it through.
  const ours = new Set(run.of("session.started").find(({ session: id }) => id === session)!.data.tools.names);
  assert.ok(clients.offered("claude").length > 0 && clients.offered("claude").every((name) => name.startsWith("mcp__keraia__") && ours.has(name.slice("mcp__keraia__".length))), clients.offered("claude").join());
  assert.deepEqual(clients.offered("codex"), ["find", "read", "search"]);
  assert.deepEqual(run.of("tool.called").map(({ data }) => data.tool), ["propose_plan", "ask_colleague", "find", "write_section", "ask_colleague", "find", "submit"]);
  assert.deepEqual([run.of("tool.denied"), run.of("tool.failed")], [[], []]);
  // Each request to a vendor stands in the ledger, and there is no other.
  assert.equal(clients.asked("claude"), run.of("model.requested", session).length);
  assert.equal(clients.asked("codex"), run.of("model.requested").filter(({ data }) => data.role === "colleague").length);
  assert.ok(run.of("model.responded").every(({ data }) => data.outcome === "ok" && !data.unasked));

  await ended(run);
  const kept = `${wordsBelow(run.root)}\n${JSON.stringify(run.seams.log.entries)}`.toLowerCase();
  assert.ok(kept.includes(ANSWER.toLowerCase()), "the search would find it");
  for (const address of ADDRESSES) assert.ok(!kept.includes(address.toLowerCase()), "the address of an account is kept");
  assert.deepEqual(clients.logins(), logins, "both are still signed in");
});
