// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createProjections } from "../../src/read/projections.ts";
import { A_KEY, assertAbsent, computer, ownAt, stage, test } from "./support.ts";

const HOST = "canary-host.example.org";
const PRIVATE = [HOST, "canary-path", "CANARY_VARIABLE"];

test("SETTINGS-24 address and variable stay in keraia.toml and in the answers about the settings", async () => {
  const world = computer({ env: { CANARY_VARIABLE: A_KEY } });
  const detail = `cannot serve https://${HOST}/canary-path with ${A_KEY}`;
  const one = await stage({ world, models: { own: [{ steps: [{ fail: "invalid_request", detail }] }] }, modules: { read: createProjections } });
  const shown = await one.choose({ generator: ownAt(`https://${HOST}/canary-path/v1`, { keyVariable: "CANARY_VARIABLE" }) });
  assert.deepEqual([shown.destinations[0]!.host, shown.destinations[0]!.keyVariable, shown.destinations[0]!.name], [HOST, "CANARY_VARIABLE", HOST]);
  assert.deepEqual((one.decisions()[0]!["destinations"] as object[])[0], { entry: "own", service: null, roles: ["generator"], sends: ["conversation", "draft", "source_texts", "work_files"] });
  const recorded = one.events().findLast((event) => event.type === "config.recorded")!;
  assert.deepEqual((recorded.data as { config: { models: unknown } }).config.models, { own: { provider: "openai-chat", model: "example-model-1", capabilities: { tools: true }, endpoint: "remote" } });

  const session = await one.create();
  await one.say(session, "Go.");
  await one.rests(session, "paused", "provider_error");
  const answers = [];
  for (const operation of ["getHealth", "getCapabilities", "getProject"] as const) answers.push((await one.client.call(operation)).ok());
  answers.push((await one.client.call("getSession", { params: { session } as never })).ok());
  // This one has no script, as if its key were missing.
  await one.choose({ generator: ownAt(`https://${HOST}/canary-path/v2`, { keyVariable: "CANARY_VARIABLE" }) });
  answers.push((await one.client.call("createSession", { body: { document: "other" } })).refused("not_configured"));
  await one.stop();

  const files = readdirSync(one.root, { recursive: true, encoding: "utf8" }).filter((name) => name !== "keraia.toml" && statSync(join(one.root, name)).isFile());
  assert.ok(files.some((name) => name.endsWith("events.jsonl")));
  // What is recorded holds neither the values nor a hash of them that could be guessed.
  assertAbsent([...PRIVATE, A_KEY, shown.revision, shown.consent!], answers, one.seams.log.entries, ...files.map((name) => readFileSync(join(one.root, name), "latin1")));
});
