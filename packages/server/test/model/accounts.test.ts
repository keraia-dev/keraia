// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConfig } from "@keraia/kernel/project";
import { createModels } from "../../src/outside/models.ts";
import type { Surroundings } from "../../src/outside/index.ts";

/** The names of entries that share the limits of one account. */
function shared(models: Record<string, object>): string[][] {
  const config = parseConfig({ project: { name: "x" }, models: Object.fromEntries(Object.entries(models).map(([name, more]) => [name, { provider: "openai-chat", model: name, ...more }])) });
  const { account } = createModels({ site: { root: "/nowhere", config }, clock: {}, socket: "/nowhere/s" } as unknown as Surroundings, {});
  return Object.values(Object.groupBy(Object.keys(models), (name) => account!(name))) as string[][];
}

test("entries share the limits of an account only where they really go to the same address with the same key", () => {
  // Neither names an address or a variable, and they are two providers.
  assert.deepEqual(shared({ a: { service: "deepseek" }, b: { service: "mistral" }, c: { service: "deepseek" }, d: {} }), [["a", "c"], ["b"], ["d"]]);
  // What an entry leaves out is the same as what another writes down.
  assert.deepEqual(shared({ a: {}, b: { base_url: "https://api.openai.com/v1", api_key_env: "OPENAI_API_KEY" }, c: { api_key_env: "ANOTHER" } }), [["a", "b"], ["c"]]);
  assert.deepEqual(shared({ a: { service: "deepseek" }, b: { service: "deepseek", api_key_env: "DEEPSEEK_API_KEY" } }), [["a", "b"]]);
});
