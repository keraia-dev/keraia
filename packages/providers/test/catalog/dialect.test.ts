// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type Effort, type ModelConfig, type ModelRequest, ProviderConfigError, collect, respond } from "../../src/index.ts";
import { type Dialect, dialectProblem, openaiChat } from "../../src/openai-chat.ts";
import { type Answer, type SseEvent, serve, sse } from "../support/server.ts";

const KEY = "my-Private.Key_0123456789";
const chunk = (delta: object, finish_reason: string | null = null): SseEvent => ({ id: "c-1", object: "chat.completion.chunk", created: 1, model: "some-model", choices: [{ index: 0, delta, finish_reason }] });
const answered = (finish = "stop") => sse([chunk({ content: "x" }), chunk({}, finish), "[DONE]"]);
const ask: ModelRequest = { system: "You write.", messages: [{ role: "user", text: "Go" }], maxOutput: 100 };
const config = (url: string): ModelConfig => ({ provider: "openai-chat", model: "some-model", base_url: `${url}/v1`, capabilities: { structured_output: "json_schema", tools: true, sampling_params: true } });

async function send(dialect: Dialect | undefined, request: ModelRequest = ask, answer: Answer = answered()) {
  await using server = await serve(answer);
  const provider = openaiChat(config(server.url), KEY, {}, ...(dialect ? [dialect] : []));
  const result = await collect(respond(provider, request, { retry: { maxRetries: 0 } }));
  return { result, provider, seen: server.seen };
}

describe("a dialect", () => {
  test("that says nothing changes no byte of a request", async () => {
    const requests: ModelRequest[] = [
      { ...ask, effort: "xhigh", temperature: 0, cacheKey: "c" }, { ...ask, output: { name: "o", schema: { type: "object", properties: { a: { type: "string" } }, required: ["a"], additionalProperties: false } } },
      { ...ask, tools: [{ name: "read", description: "Read", parameters: { type: "object", properties: {}, required: [], additionalProperties: false } }] },
    ];
    for (const request of requests) {
      const [without, empty] = [await send(undefined, request), await send({}, request)];
      assert.equal(JSON.stringify(empty.seen[0]!.body), JSON.stringify(without.seen[0]!.body));
      assert.deepEqual(Object.keys(empty.seen[0]!.headers), Object.keys(without.seen[0]!.headers));
    }
  });

  test("changes how a request is spelled, and nothing else of it", async () => {
    const plain = (await send(undefined, { ...ask, effort: "max" })).seen[0]!.body;
    const { max_tokens, stream_options, reasoning_effort, ...same } = plain;
    assert.deepEqual([max_tokens, stream_options, reasoning_effort], [100, { include_usage: true }, "max"]);
    const spelled = (await send({ limit: "max_completion_tokens", usage: "unasked", efforts: { max: "highest" }, constants: { provider: { allow_fallbacks: false, require_parameters: true } } }, { ...ask, effort: "max" })).seen[0]!.body;
    assert.deepEqual(spelled, { ...same, max_completion_tokens: 100, reasoning_effort: "highest", provider: { allow_fallbacks: false, require_parameters: true } });
  });

  test("an effort the server does not have is refused before anything is sent, never replaced by another", async () => {
    const { result, seen } = await send({ efforts: { low: "low", high: "high" } }, { ...ask, effort: "xhigh" as Effort });
    assert.ok(!result.ok && result.error.kind === "invalid_request" && !result.error.retryable);
    assert.match(result.error.detail, /low, high/);
    assert.equal(seen.length, 0);
    assert.ok((await send({ efforts: {} })).result.ok, "without an effort there is nothing to refuse");
  });

  test("cannot replace a field of ours, or switch anything on at the server", async () => {
    const ours = { model: "other", messages: [], stream: false, stream_options: {}, tools: [], tool_choice: "none", response_format: {}, store: true, max_tokens: 1, max_completion_tokens: 1, reasoning_effort: "low", temperature: 1, prompt_cache_key: "k" };
    const switches = { plugins: [{ id: "web" }], web_search_options: {}, models: ["a", "b"], route: "fallback", transforms: ["middle-out"], search_parameters: { mode: "on" }, provider: { allow_fallbacks: true }, server_tools: [], store: false };
    const entries = [...Object.entries(ours), ...Object.entries(switches), ["provider", { require_parameters: false }], ["provider", { order: ["x"] }], ["provider", {}], ["provider", null], ["__proto__", 1]] as [string, unknown][];
    for (const [field, value] of entries) {
      const dialect: Dialect = { constants: Object.fromEntries([[field, value]]) };
      assert.ok(dialectProblem(dialect), `${field}: ${JSON.stringify(value)}`);
      assert.throws(() => openaiChat(config("http://127.0.0.1:1"), KEY, {}, dialect), ProviderConfigError);
    }
    assert.equal(dialectProblem({ constants: { provider: { allow_fallbacks: false, require_parameters: true } } }), undefined);
  });

  test("gives further finish reasons a meaning that exists, and no word of the protocol another one", async () => {
    const ending = async (word: string, dialect: Dialect = { finish: { model_length: "length", sensitive: "refusal" } }) => {
      const { result } = await send(dialect, ask, answered(word));
      return result.ok ? result.response.stop : result.error.kind;
    };
    assert.deepEqual([await ending("model_length"), await ending("sensitive"), await ending("stop"), await ending("length")], ["length", "refusal", "end", "length"]);
    for (const word of ["whatever", "function_call", "constructor", "error"]) assert.equal(await ending(word), "malformed_output", word);
    assert.equal(await ending("model_length", {}), "malformed_output");
    for (const finish of [{ length: "end" }, { content_filter: "end" }, { function_call: "end" }, { cut: "fine" }, { cut: undefined }]) assert.ok(dialectProblem({ finish } as unknown as Dialect), JSON.stringify(finish));
  });
});
