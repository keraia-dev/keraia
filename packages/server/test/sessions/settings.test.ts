// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { projectPaths } from "@keraia/kernel/project";
import type { CheckerPort } from "../../src/ports/index.ts";
import { newProject } from "../support/project.ts";
import { type SceneOptions, agent, ended, scene, test } from "./support.ts";

const local = (identity: Awaited<ReturnType<CheckerPort["identity"]>>): CheckerPort => ({ identity: async () => identity, score: async () => ({ ok: false, reason: "worker_unavailable" as never, detail: "" }) });
const roles = (change: Record<string, string>): SceneOptions => ({ settings: (config) => ({ ...config, roles: { ...config.roles, ...change } }) });

test("a session does not begin without what its settings name, and nothing is recorded", async () => {
  const cases: [name: string, options: SceneOptions, setting: string][] = [
    ["nobody writes", roles({ generator: "none" }), "roles.generator"],
    ["the local checker is not installed", { ...roles({ checker: "minicheck" }), local: local({ ok: false, detail: "no weights" }) }, "roles.checker"],
    ["the local checker cannot write", { ...roles({ generator: "minicheck" }), local: local({ ok: true, binding: { method: "none" } }) }, "roles.generator"],
  ];
  for (const [name, options, setting] of cases) {
    const run = await scene(options);
    const { length } = run.events();
    assert.equal((await run.client.call("createSession", { body: { document: "review" } })).refused("not_configured").details?.setting, setting, name);
    assert.equal(run.events().length, length);
    await ended(run);
  }
  const root = newProject();
  writeFileSync(projectPaths(root).instructions, "x".repeat(20_000));
  const run = await scene({ root });
  assert.deepEqual((await run.client.call("createSession", { body: { document: "review" } })).refused("settings_invalid").details, { fields: [{ path: "INSTRUCTIONS.md", problem: "has more than 16000 characters" }] });
  await ended(run);
});

test("a session records all it is bound to, and the model is sent exactly that", async () => {
  const root = newProject();
  writeFileSync(projectPaths(root).instructions, "Write in short sentences.\n");
  const minicheck = { method: "minicheck", model: "bespoke", revision: "1", weights: `sha256:${"a".repeat(64)}` } as const;
  const run = await scene({ root, script: agent, ...roles({ checker: "minicheck", auditor: "other" }), local: local({ ok: true, binding: minicheck }) });
  const session = await run.create();
  await run.say(session, "Write.");
  await run.rests(session, "paused", "plan_confirmation");
  const { data } = run.of("session.started")[0]!;
  assert.deepEqual([data.roles.checker, data.roles.extractor], [minicheck, { method: "none" }]);
  assert.deepEqual(data.roles.generator, { method: "llm", provider: "openai-chat", model: "gen-1", family: "faux/a", endpoint: "local" });
  assert.deepEqual(Object.keys(data.prompts).toSorted(), ["checker", "generator"]);
  const [request] = run.requests();
  assert.ok(request!.system.startsWith(await run.text(data.prompts.generator!)));
  assert.match(request!.system, /<instructions>\nWrite in short sentences\.\n<\/instructions>$/);
  assert.deepEqual(request!.tools.map(({ name }) => name), data.tools.names);
  assert.deepEqual((JSON.parse(await run.text(data.tools.schemas)) as { name: string }[]).map(({ name }) => name), data.tools.names);
  assert.equal(data.config, run.of("config.recorded").at(-1)!.data.hash);
  assert.equal(data.policy, run.of("policy.recorded").at(-1)!.data.hash);
  await ended(run);
});

test("the tools of a session are those its settings and this machine allow, always in one order", async () => {
  const OWN = ["propose_plan", "search", "read", "find", "write_section", "revise", "submit", "escalate"];
  const cases: [SceneOptions, string[]][] = [
    [{}, [...OWN, "shell", "ws_write"]],
    [{ sandbox: false }, [...OWN, "ws_write"]],
    [{ settings: (config) => ({ ...config, tools: { ...config.tools, shell: false, workspace: false } }) }, OWN],
    [{ settings: (config) => ({ ...config, web: { ...config.web, search: "brave" } }) }, [...OWN, "shell", "web_search", "ws_write"]],
    [{ settings: (config) => ({ ...config, web: { ...config.web, search: "brave" }, tools: { ...config.tools, web_search: false } }) }, [...OWN, "shell", "ws_write"]],
  ];
  for (const [options, names] of cases) {
    const run = await scene(options);
    await run.create();
    assert.deepEqual(run.of("session.started")[0]!.data.tools.names, names);
    assert.equal(run.of("session.started")[0]!.data.sandbox.active, options.sandbox ?? true);
    await ended(run);
  }
});
