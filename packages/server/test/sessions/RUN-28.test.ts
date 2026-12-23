// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectPaths } from "@keraia/kernel/project";
import type { ProjectConfig } from "@keraia/schema";
import { copyOf } from "./copies.ts";
import { type SceneOptions, READY, always, ended, scene, scriptedTools, test, text } from "./support.ts";

const PRIVATE_URL = "http://10.1.2.3:8080/v1";
type Model = ProjectConfig["models"][string];
const model = (name: string, change: Partial<Model>) => ({ settings: (config: ProjectConfig): ProjectConfig => ({ ...config, models: { ...config.models, [name]: { ...config.models[name]!, ...change } } }) });

/** Everything somebody can change between a stop and a start, and how the answer calls it. */
const CHANGES: { name: string; options?: SceneOptions; before?: (root: string) => void; changed: string[] }[] = [
  { name: "the address of the model", options: model("gen", { base_url: PRIVATE_URL }), changed: ["models.gen.base_url", "models.gen.endpoint"] },
  { name: "the key of the model", options: model("gen", { api_key_env: "OTHER_KEY" }), changed: ["models.gen.api_key_env"] },
  { name: "the model", options: model("gen", { model: "gen-9" }), changed: ["models.gen.model"] },
  { name: "the model is gone", options: { settings: (config) => ({ ...config, roles: { ...config.roles, generator: "other" }, models: Object.fromEntries(Object.entries(config.models).filter(([name]) => name !== "gen")) }) }, changed: ["models.gen"] },
  { name: "the address for registries", options: { settings: (config) => ({ ...config, sources: { ...config.sources, contact_email: "somebody@example.org" } }) }, changed: ["sources.contact", "sources.contact_email"] },
  { name: "whether queries are confirmed", options: { settings: (config) => ({ ...config, web: { ...config.web, confirm_queries: true } }) }, changed: ["web.confirm_queries"] },
  { name: "the policy", options: { policy: (policy) => ({ ...policy, support: { ...policy.support, allow_abstract_support: true } }) }, changed: ["policy.support.allow_abstract_support"] },
  { name: "the prompt of another role", options: { prompts: { checker: "Judge harder." } }, changed: ["prompts.checker"] },
  { name: "the instructions", before: (root) => writeFileSync(projectPaths(root).instructions, "Write in short sentences.\n"), changed: ["instructions"] },
  { name: "the tools", options: { settings: (config) => ({ ...config, tools: { ...config.tools, workspace: false } }) }, changed: ["tools", "tools.workspace"] },
  { name: "the tools of the program", options: { tools: (() => { const tools = scriptedTools(); return { ...tools, tools: tools.tools.slice(1) }; })() }, changed: ["tools"] },
  { name: "the sandbox", options: { sandbox: false }, changed: ["sandbox", "tools"] },
  { name: "the file with the private settings is gone", before: (root) => rmSync(privateFile(root)), changed: ["models.gen.base_url", "sources.contact_email", "sources.openalex_api_key_env", "sources.s2_api_key_env", "sources.zotero.collection", "web.brave_api_key_env", "web.searxng_url"] },
];
const privateFile = (root: string): string => join(projectPaths(root).internal, "sessions.json");

/** A session that was at work when its server died. */
async function crashed(): Promise<{ root: string; session: string }> {
  const run = await scene({ script: [...READY, { steps: ["hang"] }] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.until(() => run.requests().length === 3);
  const root = run.crash();
  await run.abort(session);
  await run.rests(session, "paused", "user");
  await ended(run);
  return { root, session };
}

test("RUN-28 a session does not go on under other settings: the answer names them, nothing is recorded, and a new session can", async () => {
  const { root: origin, session } = await crashed();
  for (const { name, options = {}, before, changed } of CHANGES) {
    const root = copyOf(origin);
    before?.(root);
    const run = await scene({ root, script: always(text("ok"), 4), ...options });
    await run.rests(session, "paused", "restart");
    const { length } = run.events();
    for (const answer of [
      await run.client.call("resumeSession", { params: { session } }),
      await run.client.call("sendInput", { params: { session }, body: { text: "Go on.", mode: "queue" } }),
    ]) {
      const { details, message } = answer.refused("settings_changed");
      assert.deepEqual(details?.changed, changed, name);
      assert.ok(!JSON.stringify([details, message]).includes("10.1.2.3") && !JSON.stringify(details).includes("example.org"), "names and no values");
    }
    await run.quiet();
    assert.deepEqual([run.events().length, run.requests().length], [length, 0], name);

    const next = await run.create({ continues: session });
    await run.rests(next, "idle");
    assert.ok(run.requests().length + run.models.requests("other").length > 0, "and the message that waited is answered there");
    await ended(run);
  }
});

test("RUN-28 without a change the session goes on, and a longer patience is none", async () => {
  const { root, session } = await crashed();
  const run = await scene({ root, script: always(text("ok"), 4), ...model("gen", { timeouts: { first_byte_ms: 600_000 } } as Partial<Model>) });
  (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.rests(session, "idle");
  await ended(run);
});

test("RUN-28 another choice of models is one for new sessions: the old one goes on with its own", async () => {
  const { root, session } = await crashed();
  const run = await scene({ root, script: always(text("ok"), 4), settings: (config) => ({ ...config, roles: { ...config.roles, generator: "other", auditor: "other" }, models: { ...config.models, other: { ...config.models["other"]!, api_key_env: "OTHER_KEY" } } }) });
  (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.rests(session, "idle");
  assert.deepEqual([run.requests().length > 0, run.models.requests("other").length], [true, 0]);
  const asked = run.requests().length;
  const next = await run.create({ continues: session });
  await run.say(next, "Go on.");
  await run.rests(next, "idle");
  assert.deepEqual([run.requests().length, run.models.requests("other").length > 0], [asked, true]);
  await ended(run);
});

test("RUN-28 a session that was begun with another model for a role keeps it, and is compared with that", async () => {
  const before = await scene({ script: [] });
  const session = await before.create({ roles: { generator: "other" }, autoConfirmPlan: true });
  const root = before.crash();
  await ended(before);
  const run = await scene({ root, script: [] });
  await run.say(session, "Go.");
  await run.rests(session, "idle");
  assert.ok(run.models.requests("other").length > 0 && run.requests().length === 0);
  await ended(run);
});

test("RUN-28 the private settings are in no event, and their file does not have them either", async () => {
  const run = await scene({ script: [...READY], ...model("gen", { base_url: PRIVATE_URL, api_key_env: "MY_PRIVATE_KEY_NAME" }) });
  await run.planned();
  assert.ok(existsSync(privateFile(run.root)));
  const kept = readFileSync(privateFile(run.root), "utf8");
  for (const place of [kept, JSON.stringify(run.events())]) assert.doesNotMatch(place, /10\.1\.2\.3|MY_PRIVATE_KEY_NAME/);
  assert.match(kept, /models\.gen\.base_url/);
  await ended(run);
});
