// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { SERVICES, listModels } from "@keraia/providers";
import type { RoleChoices } from "../../src/contract/index.ts";
import { A_KEY, PLAIN, computer, json, ownAt, room, standIn, test } from "./support.ts";

test("SETTINGS-18 a variable of the catalogue goes to its own service and to no other address", async () => {
  const one = await room();
  const fields = async (choice: object) => ((await one.preview({ checker: choice } as RoleChoices)).refused("invalid_request").details!["fields"] as { path: string; problem: string }[])[0]!;
  for (const { keyVariable, id } of SERVICES.filter((service) => service.keyVariable !== null)) {
    const { path, problem } = await fields(ownAt("https://models.example.org/v1", { keyVariable: keyVariable! }));
    assert.equal(path, "/roles/checker/keyVariable", id);
    assert.match(problem, /belongs to .* and goes nowhere else/);
  }
  assert.equal((await fields({ use: "service", service: "groq", model: "openai/gpt-oss-120b", keyVariable: "GEMINI_API_KEY" })).path, "/roles/checker/keyVariable");
  // Nor does the usual variable of a protocol go along without having been named.
  for (const provider of ["anthropic", "openai-chat", "openai-responses", "gemini"] as const) assert.equal((await one.shown({ checker: { ...ownAt("https://models.example.org"), provider } })).destinations[0]!.keyVariable, undefined, provider);
  // The address of a service is that of the catalogue.
  assert.equal((await fields({ use: "service", service: "google", model: "gemini-helium", address: "https://models.example.org/v1" })).path, "/roles/checker/address");
  assert.equal((await fields({ use: "service", service: "azure", model: "gpt-5.4", address: "https://models.example.org/openai/v1" })).path, "/roles/checker/address");
  assert.equal((await fields({ use: "service", service: "azure", model: "gpt-5.4" })).path, "/roles/checker/address");
});

test("SETTINGS-18 a key does not cross the network in the clear, and texts do only with a word about it", async () => {
  const one = await room();
  const problemsOf = async (address: string, keyVariable?: string) => {
    const { setup, consent } = await one.shown({ checker: ownAt(address, keyVariable === undefined ? {} : { keyVariable }) });
    return [setup.problems.filter(({ code }) => code === "unencrypted").map(({ blocks }) => blocks), consent !== undefined];
  };
  assert.deepEqual(await problemsOf("http://192.168.1.20:8000/v1", "EXAMPLE_API_KEY"), [[true], false]);
  assert.deepEqual(await problemsOf("http://192.168.1.20:8000/v1"), [[false], true]);
  assert.deepEqual(await problemsOf("https://192.168.1.20:8000/v1", "EXAMPLE_API_KEY"), [[], true]);
  assert.deepEqual(await problemsOf("http://127.0.0.1:8000/v1", "EXAMPLE_API_KEY"), [[], true]);
});

test("SETTINGS-18 nobody gets a key to try it, and a question goes where the catalogue says", async () => {
  const foreign = await standIn((_request, response) => json(response, { data: [] }));
  const asked: unknown[] = [];
  const world = computer({ env: { EXAMPLE_API_KEY: A_KEY, GROQ_API_KEY: A_KEY }, lists: async (model) => { asked.push(model); return { ok: true, models: ["openai/gpt-oss-120b"] }; } });
  const one = await room({ world, toml: `${PLAIN}[models.groq]\nprovider = "openai-chat"\nmodel = "x"\nbase_url = "${foreign.url}"\napi_key_env = "GROQ_API_KEY"\n` });
  await one.choose({ extractor: ownAt(foreign.url, { keyVariable: "EXAMPLE_API_KEY" }) });
  await one.settings();
  (await one.client.call("listServices")).ok();
  (await one.client.call("askService", { params: { service: "groq" }, body: {} })).ok();
  assert.deepEqual(asked, [{ service: "groq", provider: "openai-chat", model: "any" }]);
  assert.deepEqual(foreign.requests, []);
});

test("SETTINGS-18 a server that sends a request with a key on to another one does not get it there", async () => {
  const target = await standIn((_request, response) => json(response, { data: [] }));
  const first = await standIn((_request, response) => { response.writeHead(307, { location: `${target.url}/models` }).end(); });
  const list = await listModels({ provider: "openai-chat", model: "any", base_url: first.url, api_key_env: "EXAMPLE_API_KEY" }, { env: { EXAMPLE_API_KEY: A_KEY } });
  assert.equal(list.ok, false);
  assert.deepEqual([first.requests.map(({ headers }) => headers["authorization"]), target.requests], [[`Bearer ${A_KEY}`], []]);
});
