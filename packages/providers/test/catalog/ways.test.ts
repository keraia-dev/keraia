// SPDX-License-Identifier: AGPL-3.0-only

// Every way of every service, taken against what its documentation says.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type Effort, type ModelConfig, type ModelRequest, type Provider, SERVICES, collect, configProblem, createProvider, respond, withService } from "../../src/index.ts";
import { dialectOf } from "../../src/catalog/resolve.ts";
import { dialectProblem, openaiChat } from "../../src/openai-chat.ts";
import { type TestServer, serve, sse } from "../support/server.ts";
import { says as googleSays, stop as googleStop } from "../protocols/google.ts";
import { type Documented, CHAT, MISTRAL_RESPONSES, answerOf, standIn } from "./vendors.ts";

const KEY = "a-key-for-tests-0123";
const once = { retry: { maxRetries: 0 } };
const ask: ModelRequest = { system: "You write.", messages: [{ role: "user", text: "Go" }], maxOutput: 100 };
const closed = (properties: object) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const read = { name: "read", description: "Read a source", parameters: closed({ source: { type: "string" } }) };
const output = { name: "verdict", schema: closed({ holds: { type: "boolean" } }) };

const configOf = (service: string, provider: string, model: string): ModelConfig => ({ provider, service, model, ...(service === "azure" && { base_url: "https://my-lab.openai.azure.com/openai/v1/" }) }) as ModelConfig;

/** The provider as `createProvider` makes it, apart from the host. */
function chatAt(server: TestServer, id: string, model: string): Provider {
  const written = configOf(id, "openai-chat", model);
  const config = withService(written);
  return openaiChat({ ...config, base_url: `${server.url}${new URL(config.base_url ?? "https://api.openai.com/v1").pathname}` }, KEY, {}, dialectOf(written));
}

describe("the entries", () => {
  test("have one name each, sources, a date, and terms with a source", () => {
    assert.equal(new Set(SERVICES.map(({ id }) => id)).size, SERVICES.length);
    for (const { id, kind, ways, checked, terms, keyVariable, keyPage, program, client, page, signIn } of SERVICES) {
      assert.match(id, /^[a-z0-9][a-z0-9-]{0,63}$/);
      assert.ok(checked.sources.length > 0 && checked.sources.every((source) => source.startsWith("https://")), id);
      assert.ok(terms.length > 0 && terms.every(({ source, note, date }) => source.startsWith("https://") && note.length > 10 && /^\d{4}-\d{2}-\d{2}$/.test(date)), id);
      assert.equal(kind === "agent", ways.length === 0 && program !== undefined && client !== undefined, id);
      assert.equal(new Set(ways.map(({ provider }) => provider)).size, ways.length, id);
      assert.equal(kind === "agent" || kind === "local", page?.startsWith("https://") === true, id);
      assert.equal(kind === "agent", signIn !== undefined, id);
      // A key goes only to a vendor's own address, and never in the clear.
      if (kind === "local" || kind === "agent") assert.deepEqual([keyVariable, keyPage], [null, null], id);
      else assert.ok(/^[A-Z][A-Z0-9_]+$/.test(keyVariable!) && keyPage!.startsWith("https://"), id);
      for (const { address, addressForm } of ways) assert.ok(address === null ? addressForm : kind === "local" ? address.startsWith("http://127.0.0.1:") : address.startsWith("https://"), id);
    }
  });

  test("replace no field of a request and switch nothing on at a server", () => {
    for (const { id, ways } of SERVICES) for (const { dialect } of ways) assert.equal(dialectProblem(dialect ?? {}), undefined, id);
  });

  test("are all compared with their documentation", () => {
    const chat = SERVICES.filter(({ ways }) => ways.some(({ provider }) => provider === "openai-chat")).map(({ id }) => id);
    assert.deepEqual(Object.keys(CHAT).sort(), chat.sort());
  });
});

describe("a request in the protocol openai-chat", () => {
  const text = [{ content: "Hel" }, { content: "lo" }];
  const native = [{ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "read", arguments: '{"sou' } }] }, { tool_calls: [{ index: 0, function: { arguments: 'rce":"a"}' } }] }];
  const enveloped = [{ content: '{"text":"","tool_calls":[{"name":"read","argu' }, { content: 'ments":{"source":"a"}}]}' }];

  for (const [id, vendor] of Object.entries(CHAT)) {
    const run = async (request: ModelRequest, deltas: readonly object[], end = "stop", documented: Documented = vendor) => {
      await using server = await serve(standIn(documented, answerOf(documented, deltas, end)));
      const provider = chatAt(server, id, documented.model);
      return { result: await collect(respond(provider, request, once)), seen: server.seen, provider };
    };

    test(`holds nothing that ${id} does not document, and its answer is read whole`, async () => {
      const { result, seen } = await run(ask, text);
      assert.ok(result.ok, JSON.stringify(result));
      assert.deepEqual([result.response.text, result.response.stop, result.response.model, result.usage?.input, result.usage?.output], ["Hello", "end", vendor.model, 100, 7]);
      assert.equal(seen[0]!.headers.authorization, `Bearer ${KEY}`);
    });

    test(`offers tools the way ${id} takes them`, async () => {
      const { capabilities } = (await run(ask, text)).provider;
      if (!capabilities.tools && capabilities.structured_output === "none") {
        const { result, seen } = await run({ ...ask, tools: [read] }, text);
        assert.ok(!result.ok && result.error.kind === "invalid_request" && seen.length === 0, "a model that can neither call nor follow a schema is told so before anything is sent");
        return;
      }
      const { result } = await run({ ...ask, tools: [read] }, capabilities.tools ? native : enveloped, capabilities.tools ? "tool_calls" : "stop");
      assert.ok(result.ok, JSON.stringify(result));
      assert.deepEqual([result.response.stop, result.response.toolCalls.map(({ name, arguments: args }) => [name, args])], ["tool_use", [["read", { source: "a" }]]]);
    });

    test(`asks ${id} for an object of a given shape the way it can give one`, async () => {
      const { capabilities } = (await run(ask, text)).provider;
      const forced = capabilities.structured_output === "none" && capabilities.tools && capabilities.forced_tool_choice;
      const { result, seen } = await run({ ...ask, output }, forced ? [{ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "verdict", arguments: '{"holds":true}' } }] }] : [{ content: '{"holds":true}' }], forced ? "tool_calls" : "stop");
      assert.ok(result.ok, JSON.stringify(result));
      assert.deepEqual([JSON.parse(result.response.text), result.response.stop], [{ holds: true }, "end"]);
      const { body } = seen[0]!;
      const [asked] = [body["response_format"] ? "schema" : body["tool_choice"] ? "tool" : JSON.stringify(body["messages"]).includes("JSON Schema") ? "prompt" : "nothing"];
      assert.equal(asked, capabilities.structured_output !== "none" ? "schema" : forced ? "tool" : "prompt");
    });

    test(`sends ${id} an effort that it has, or nothing at all`, async () => {
      for (const effort of ["low", "medium", "high", "xhigh", "max"] satisfies Effort[]) {
        const { result, seen } = await run({ ...ask, effort }, text);
        if (result.ok) assert.equal(seen[0]!.body["reasoning_effort"], effort);
        else assert.deepEqual([result.error.kind, seen.length], ["invalid_request", 0], `${effort}: ${JSON.stringify(result.error)}`);
      }
    });

    test(`understands how an answer of ${id} can end`, async () => {
      for (const [word, meaning] of Object.entries({ stop: "end", length: "length", content_filter: "refusal", ...vendor.ends })) {
        const { result } = await run(ask, text, word);
        assert.equal(result.ok ? result.response.stop : result.error.kind, meaning, word);
      }
    });
  }
});

describe("the other protocols", () => {
  const message = (model: string) => sse([
    { type: "message_start", message: { id: "m1", model, content: [], usage: { input_tokens: 5, output_tokens: 1 } } }, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } },
    { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } }, { type: "message_stop" },
  ]);
  const cases: [id: string, provider: string, model: string, path: string, header: string, sent: string][] = [
    ["anthropic", "anthropic", "claude-opus-5-6", "/v1/messages", "x-api-key", KEY],
    ["minimax", "anthropic", "MiniMax-M4", "/anthropic/v1/messages", "x-api-key", KEY],
    ["opencode", "anthropic", "claude-opus-5-6", "/inference/anthropic/v1/messages", "x-api-key", KEY],
    ["google", "gemini", "gemini-helium", "/v1beta/models/gemini-helium:streamGenerateContent?alt=sse", "x-goog-api-key", KEY],
    ["opencode", "gemini", "gemini-helium", "/inference/google/v1beta/models/gemini-helium:streamGenerateContent?alt=sse", "x-goog-api-key", KEY],
    ["openai", "openai-responses", "gpt-6.2-sol", "/v1/responses", "authorization", `Bearer ${KEY}`],
    ["azure", "openai-responses", "gpt-6.2-sol", "/openai/v1/responses", "authorization", `Bearer ${KEY}`],
    ["mistral", "openai-responses", "mistral-large-4", "/v1/responses", "authorization", `Bearer ${KEY}`],
    ["opencode", "openai-responses", "gpt-6.2-sol", "/inference/openai/v1/responses", "authorization", `Bearer ${KEY}`],
  ];

  test("cover every way that is not openai-chat", () => {
    const ways = SERVICES.flatMap(({ id, ways }) => ways.filter(({ provider }) => provider !== "openai-chat").map(({ provider }) => `${id} ${provider}`));
    assert.deepEqual(cases.map(([id, provider]) => `${id} ${provider}`).sort(), ways.sort());
  });

  test("ask Mistral for a call, an object and an effort in fields that it documents, and forbid it to store", async () => {
    const { says } = await import("../protocols/openai.ts");
    const written = configOf("mistral", "openai-responses", "mistral-large-4");
    for (const more of [{ tools: [read], effort: "high" }, { output, effort: "low" }] as const) {
      await using server = await serve(says([{ type: "message", id: "o1", role: "assistant", status: "completed", content: [{ type: "output_text", text: '{"holds":true}', annotations: [] }] }], { model: "mistral-large-4" }));
      const { service: _, ...config } = withService(written);
      const result = await collect(respond(createProvider({ ...config, base_url: `${server.url}/v1`, api_key_env: "THE_KEY" }, { env: { THE_KEY: KEY } }), { ...ask, ...more }, once));
      assert.ok(result.ok, JSON.stringify(result));
      const { body } = server.seen[0]!;
      assert.deepEqual(Object.keys(body).filter((field) => !MISTRAL_RESPONSES.split(" ").includes(field)), []);
      assert.deepEqual([body["store"], body["reasoning"]], [false, { effort: more.effort }]);
      assert.equal("tools" in more ? body["tools"][0].name : body["text"].format.type, "tools" in more ? "read" : "json_schema");
    }
  });

  test("reach the documented path with the key where the service expects it", async () => {
    const { says } = await import("../protocols/openai.ts");
    for (const [id, provider, model, path, header, sent] of cases) {
      const written = configOf(id, provider, model);
      assert.equal(configProblem(written), undefined, id);
      const { base_url, service: _, api_key_env: __, ...config } = withService(written);
      const address = new URL(base_url ?? { anthropic: "https://api.anthropic.com", gemini: "https://generativelanguage.googleapis.com/v1beta", "openai-responses": "https://api.openai.com/v1" }[provider]!);
      const answer = provider === "anthropic" ? message(model) : provider === "gemini" ? googleSays(googleStop([{ text: "Hello" }])) : says([{ type: "message", id: "o1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Hello", annotations: [] }] }]);
      await using server = await serve(answer);
      const made = createProvider({ ...config, base_url: `${server.url}${address.pathname.replace(/\/$/, "")}`, api_key_env: "THE_KEY" } as ModelConfig, { env: { THE_KEY: KEY } });
      const result = await collect(respond(made, ask, once));
      assert.equal(server.seen[0]?.path, path, `${id} ${provider}`);
      assert.equal(server.seen[0]!.headers[header], sent, `${id} ${provider}`);
      assert.ok(result.ok, `${id} ${provider}: ${JSON.stringify(result)}`);
      assert.equal(result.response.text, "Hello");
    }
  });
});
