// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Strict, Text } from "@keraia/schema";
import { type ModelConfig, type ModelRequest, type StreamEvent, callRole, collect, createProvider, respond } from "../../src/index.ts";
import { recordedTurn } from "../../src/protocols/record.ts";
import { type SseEvent, json, serve, sse } from "../support/server.ts";
import { answer, body as responseBody, call, message, openai, reasoning, says, usage } from "./openai.ts";

const env = { THE_KEY: "sk-INVENTED-0123456789" };
const at = (url: string, more: Partial<ModelConfig> = {}) => createProvider({ provider: "openai-responses", model: "gpt-6.2-sol", base_url: `${url}/v1`, api_key_env: "THE_KEY", ...more }, { env });
const once = { retry: { maxRetries: 0 } };
const ask: ModelRequest = { system: "You write.", messages: [{ role: "user", text: "Go" }] };
const read = { name: "read", description: "Read a source", parameters: { type: "object", properties: { source: { type: "string" } }, required: ["source"], additionalProperties: false } };
const withTool: ModelRequest = { ...ask, tools: [read] };

const run = async (events: readonly SseEvent[], request = ask, more: Partial<ModelConfig> = {}) => {
  await using server = await openai(sse(events));
  const result = await collect(respond(at(server.url, more), request, once));
  return { result, seen: server.seen[0]!, body: server.seen[0]?.body ?? {} };
};
const good = async (...given: Parameters<typeof run>) => {
  const { result, ...sent } = await run(...given);
  assert.ok(result.ok, JSON.stringify(result));
  return { ...sent, usage: result.usage, response: result.response };
};
const failed = async (...given: Parameters<typeof run>) => {
  const { result } = await run(...given);
  assert.ok(!result.ok, JSON.stringify(result));
  return result.error;
};
const joined = (events: readonly StreamEvent[], type: "text_delta" | "reasoning_delta") => events.flatMap((event) => (event.type === type ? [event.text] : [])).join("");

describe("openai-responses", () => {
  test("reads text, reasoning, usage, model and response ID from the stream", async () => {
    await using server = await openai(says([reasoning("", { summary: [{ type: "summary_text", text: "First" }, { type: "summary_text", text: "Second" }] }), message("Hello there")]));
    const events: StreamEvent[] = [];
    for await (const event of at(server.url).stream(ask)) events.push(event);
    assert.deepEqual(events[0], { type: "response_meta", model: "gpt-6.2-sol", family: "openai/gpt", responseId: "resp_1" });
    assert.deepEqual([joined(events, "text_delta"), joined(events, "reasoning_delta")], ["Hello there", "First\n\nSecond"]);
    // The prompt includes what was read from the cache and written to it, the answer includes the reasoning.
    assert.deepEqual(events.at(-2), { type: "usage", usage: { input: 30, output: 37, cacheRead: 60, cacheWrite: 10 } });
    const end = events.at(-1)!;
    assert.ok(end.type === "stop" && end.reason === "end");
    const raw = JSON.parse(end.raw);
    assert.deepEqual([raw.id, raw.model, raw.status, raw.output.length, raw.usage], ["resp_1", "gpt-6.2-sol", "completed", 2, usage]);
    assert.ok(!end.raw.includes("an echo of the prompt"), "the ledger has the prompt already");
  });

  test("sends what OpenAI documents, stores nothing and has no tool of the server", async () => {
    const { body, seen } = await good(answer([message("x")]), {
      ...withTool, effort: "max", cacheKey: "s1", messages: [
        { role: "user", text: "Go" }, { role: "assistant", text: "Reading", toolCalls: [{ id: "c1", name: "read", arguments: { source: "a" } }] }, { role: "tool", results: [{ id: "c1", text: "gone", isError: true }] },
      ],
    });
    assert.equal(seen.path, "/v1/responses");
    assert.deepEqual(body, {
      model: "gpt-6.2-sol", stream: true, store: false, instructions: "You write.", max_output_tokens: 128_000, reasoning: { effort: "max" },
      input: [
        { role: "user", content: "Go" }, { role: "assistant", content: "Reading" }, { type: "function_call", call_id: "c1", name: "read", arguments: '{"source":"a"}' }, { type: "function_call_output", call_id: "c1", output: "Error: gone" },
      ],
      tools: [{ type: "function", name: "read", description: "Read a source", parameters: read.parameters, strict: true }], tool_choice: "auto",
    });
  });

  test("the official address gets a key for the cache, and only it", async () => {
    const real = globalThis.fetch;
    await using server = await openai(says([message("x")]));
    globalThis.fetch = ((url: string, init: RequestInit) => {
      assert.equal(url, "https://api.openai.com/v1/responses");
      return real(`${server.url}/v1/responses`, init);
    }) as typeof fetch;
    try {
      for (const more of [{}, { base_url: "https://api.openai.com/v1", api_key_env: "OPENAI_API_KEY" }]) {
        const result = await collect(respond(createProvider({ provider: "openai-responses", model: "gpt-6.2-sol", ...more }, { env: { OPENAI_API_KEY: env.THE_KEY } }), { ...ask, cacheKey: "s1" }, once));
        assert.ok(result.ok, JSON.stringify(result));
      }
    } finally {
      globalThis.fetch = real;
    }
    assert.deepEqual(server.seen.map(({ body, headers }) => [body["prompt_cache_key"], headers.authorization]), [["s1", `Bearer ${env.THE_KEY}`], ["s1", `Bearer ${env.THE_KEY}`]]);
  });

  test("a summary of the reasoning is asked for only where the configuration says so", async () => {
    // OpenAI refuses it to organisations that it has not verified.
    assert.ok(!("reasoning" in (await good(answer([message("x")]))).body));
    assert.deepEqual((await good(answer([message("x")]), ask, { capabilities: { adaptive_thinking: true } })).body["reasoning"], { summary: "auto" });
  });

  test("a structured answer uses text.format, and remarks on the way are not part of it", async () => {
    await using server = await openai(says([message("Let me check.", { phase: "commentary" }), message('{"verdict":"supported"}', { id: "msg_2", phase: "final_answer" })]));
    const role = await callRole({ provider: at(server.url), system: "s", prompt: "p", output: { name: "x", schema: Strict({ verdict: Text }) } });
    assert.ok(role.ok, JSON.stringify(role));
    assert.deepEqual(role.value, { verdict: "supported" });
    const { format } = server.seen[0]!.body["text"];
    assert.deepEqual([format.type, format.name, format.strict, format.schema.required], ["json_schema", "x", true, ["verdict"]]);
    // In a free answer they are what the model says.
    assert.equal((await good(answer([message("Let me check. ", { phase: "commentary" }), message("Yes.", { id: "msg_2" })]))).response.text, "Let me check. Yes.");
  });

  test("a model without a mode for schemas answers through a forced tool", async () => {
    const { body, response } = await good(answer([call("a", { name: "x", arguments: '{"source":"a"}' })], { model: "gpt-5.4-pro" }), { ...ask, output: { name: "x", schema: read.parameters } }, { model: "gpt-5.4-pro" });
    assert.deepEqual([body["tool_choice"], body["tools"][0].strict, response.stop, response.text], [{ type: "function", name: "x" }, false, "end", '{"source":"a"}']);
  });

  test("tool calls come only from a complete answer that ended in order to call them", async () => {
    const { response } = await good(answer([reasoning(""), message("Reading"), call("a"), call("b")]), withTool);
    assert.deepEqual([response.stop, response.text, response.toolCalls], ["tool_use", "Reading", [{ id: "c-a", name: "read", arguments: { source: "a" } }, { id: "c-b", name: "read", arguments: { source: "b" } }]]);
    for (const [reason, why] of [["max_output_tokens", "truncated"], ["content_filter", "refused"]] as const) {
      const { response: cut } = await good(answer([call("a")], { status: "incomplete", incomplete_details: { reason } }), withTool);
      assert.deepEqual([cut.toolCalls, cut.discarded], [[], [{ id: "c-a", name: "read", reason: why }]], reason);
    }
    // A call that says of itself that it is not finished does not run, though its text is valid.
    const { response: open } = await good(answer([call("a", { status: "incomplete" }), call("b")]), withTool);
    assert.deepEqual([open.toolCalls.map(({ id }) => id), open.discarded], [["c-b"], [{ id: "c-a", name: "read", reason: "invalid_json" }]]);
    const { response: twice } = await good(answer([call("a"), call("b", { call_id: "c-a" })]), withTool);
    const ids = twice.toolCalls.map(({ id }) => id);
    assert.equal(new Set(ids).size, 2);
    // The history has to name them as their results will.
    assert.deepEqual((twice.native!.content as { call_id: string }[]).map(({ call_id }) => call_id), ids);
    assert.equal((await failed(answer([call("a", { name: "" })]), withTool)).kind, "malformed_output");
  });

  test("a turn goes back with its reasoning, item by item as it came", async () => {
    const items = [reasoning("Hm"), message("Reading", { phase: "commentary" }), reasoning("", { id: "rs_2", encrypted_content: "ENC2" }), call("a"), call("b", { arguments: '{"source":' })];
    const { response } = await good(answer(items), withTool);
    const results = { role: "tool" as const, results: [{ id: "c-a", text: "1" }, { id: "c-b", text: "It was cut off", isError: true }] };
    const { body } = await good(answer([message("x")]), { ...withTool, messages: [...ask.messages, { role: "assistant", text: "Reading", native: response.native! }, results] });
    assert.deepEqual(body["input"].slice(1, 6), [...items.slice(0, 4), { ...items[4], arguments: "{}" }]);
    assert.ok(response.raw.includes('{\\"source\\":"'), "the record keeps what the model wrote");
    assert.deepEqual(recordedTurn("openai-responses", response.raw, ["c-a", "c-b"]), response.native);
  });

  test("a turn made again from its record has each ID at its own call, in whatever order the ledger holds them", async () => {
    // The broken call comes first in the answer and last in the ledger. A result must not get to the other one.
    const { response } = await good(answer([reasoning(""), call("a", { arguments: '{"source":' }), call("b")]), withTool);
    const ids = [...response.toolCalls, ...response.discarded].map(({ id }) => id);
    assert.deepEqual(ids, ["c-b", "c-a"]);
    assert.deepEqual(recordedTurn("openai-responses", response.raw, ids), response.native);
    // Calls that the record does not have: then the turn is not this one.
    for (const others of [[], ["c-a"], ["c-a", "c-x"], ["c-a", "c-b", "c-c"]]) assert.equal(recordedTurn("openai-responses", response.raw, others), undefined, others.join());
    for (const raw of ["", "{}", "[]", '{"output":3}', '{"candidates":[]}', "null"]) for (const provider of ["openai-responses", "gemini", "anthropic"]) assert.equal(recordedTurn(provider, raw, []), undefined, `${provider} ${raw}`);
  });

  test("reasoning that a server has neither stored nor handed over is left out, and what refers to it with it", async () => {
    // Mistral hands it over as text, which goes back.
    const open = reasoning("", { encrypted_content: null, content: [{ type: "reasoning_text", text: "Hm" }] });
    for (const [thought, kept] of [[open, true], [reasoning("A summary", { encrypted_content: null }), false]] as const) {
      const { response } = await good(answer([thought, call("a")]), withTool);
      const { body } = await good(answer([message("x")]), { ...withTool, messages: [...ask.messages, { role: "assistant", text: "", native: response.native! }, { role: "tool", results: [{ id: "c-a", text: "1" }] }] });
      const { id: _id, ...anonymous } = call("a");
      assert.deepEqual(body["input"].slice(1, -1), kept ? [thought, call("a")] : [anonymous]);
    }
  });

  test("every way to end has one meaning, and those without a usable answer are errors", async () => {
    const incomplete = (reason: string | undefined) => run(answer([message("Half")], { status: "incomplete", incomplete_details: reason === undefined ? null : { reason } }));
    for (const [reason, stop] of [["max_output_tokens", "length"], ["content_filter", "refusal"]] as const) {
      const { result } = await incomplete(reason);
      assert.ok(result.ok && result.response.stop === stop, reason);
    }
    for (const reason of ["max_messages", "steered", "reasoning_deadline_exceeded", "something_new", "toString", undefined]) {
      const { result } = await incomplete(reason);
      assert.ok(!result.ok && result.error.kind === "malformed_output", reason);
    }
    const { response } = await good(answer([message("", { content: [{ type: "refusal", refusal: "I can't" }] })]));
    assert.deepEqual([response.stop, response.text], ["refusal", ""]);
  });

  test("an answer that failed is sorted by its code", async () => {
    const cases: [string, string, boolean][] = [
      ["server_error", "server_error", true], ["rate_limit_exceeded", "rate_limited", true], ["insufficient_quota", "quota", false], ["invalid_prompt", "invalid_request", false], ["data_residency_mismatch", "invalid_request", false],
      ["bio_policy", "content_policy", false], ["misalignment_policy_violation", "content_policy", false], ["something_new", "server_error", true],
    ];
    for (const [code, kind, retryable] of cases) {
      const inAnswer = await failed(answer([message("Half")], { status: "failed", error: { code, message: "why" } }));
      const asEvent = await failed([...answer([message("Half")]).slice(0, 5), { type: "error", code, message: "why", param: null, sequence_number: 9 }]);
      for (const error of [inAnswer, asEvent]) assert.deepEqual([error.kind, error.retryable, error.detail.includes(code)], [kind, retryable, true], `${code} ${JSON.stringify(error)}`);
    }
    // OpenRouter and others put the number of an HTTP error there.
    const numbered = await failed([{ type: "error", error: { code: 402, message: "why" } }]);
    assert.equal(numbered.kind, "quota");
  });

  test("an answer with anything from a tool of the server is refused, for nobody asked for one", async () => {
    for (const type of ["web_search_call", "file_search_call", "code_interpreter_call", "mcp_call", "compaction", "something_new"]) {
      const error = await failed(answer([{ id: "x_1", type, status: "completed" }, message("x")]));
      assert.ok(error.kind === "malformed_output" && error.detail.includes(type), JSON.stringify(error));
    }
  });

  test("a stream that contradicts itself is malformed, never half an answer", async () => {
    const events = answer([message("Hello")]) as Record<string, any>[];
    const cases: Record<string, Record<string, any>[]> = {
      "a piece of the text is missing": events.filter(({ delta }) => delta !== "Hel"),
      "the end holds another text": events.map((event) => (event["type"] === "response.completed" ? { ...event, response: { ...event["response"], output: [message("Goodbye")] } } : event)),
      "the end holds less than was said": events.map((event) => (event["type"] === "response.completed" ? { ...event, response: { ...event["response"], output: [message("Hel")] } } : event)),
      "the end has another status": events.map((event) => (event["type"] === "response.completed" ? { ...event, response: { ...event["response"], status: "in_progress" } } : event)),
      "a text of an unknown form": answer([message("x", { content: [{ type: "output_audio", text: "" }] })]) as Record<string, any>[],
      "a second answer": [...events.slice(0, 4), { type: "response.created", response: responseBody({ id: "resp_2" }) }, ...events.slice(4)],
    };
    for (const [name, list] of Object.entries(cases)) assert.equal((await failed(list)).kind, "malformed_output", name);
    // Some servers leave the items out of the end; those that were closed before it count.
    const bare = events.map((event) => (event["type"] === "response.completed" ? { ...event, response: { ...event["response"], output: [] } } : event));
    assert.equal((await good(bare)).response.text, "Hello");
  });

  test("an answer that ended at the limit keeps what it had said, also when its last item was never closed", async () => {
    // The end of the example at https://developers.openai.com/api/reference/resources/responses/streaming-events.md has no items.
    const events = answer([message("First. ", { id: "msg_0" }), message("Half of it")], { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }) as Record<string, any>[];
    const open = events.filter(({ type, output_index }) => type !== "response.output_item.done" || output_index === 0).map((event) => (event["type"] === "response.incomplete" ? { ...event, response: { ...event["response"], output: [] } } : event));
    const { response } = await good(open);
    assert.deepEqual([response.stop, response.text], ["length", "First. Half of it"]);
    assert.ok(response.raw.includes("Half of it"), "the record has all that was said");
    const { body } = await good(answer([message("x")]), { ...ask, messages: [...ask.messages, { role: "assistant", text: response.text, native: response.native! }, { role: "user", text: "Go on" }] });
    assert.deepEqual(body["input"].slice(1, 3).map(({ content }: { content: { text: string }[] }) => content[0]!.text), ["First. ", "Half of it"]);
    // Another text than the one that was sent is still a contradiction.
    assert.equal((await failed(answer([message("Half")], { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [message("Other")] }))).kind, "malformed_output");
  });

  test("an answer without its last event was cut off, although all its items are there", async () => {
    const events = answer([message("The effect was not")]);
    for (const some of [[], events.slice(0, 5), events.slice(0, -1), [...events.slice(0, -1), "[DONE]" as const]]) {
      const error = await failed(some);
      assert.deepEqual([error.kind, error.retryable], ["transport", true]);
    }
    await using server = await serve(sse(events.slice(0, 5), "cut"));
    const result = await collect(respond(at(server.url), ask, once));
    assert.ok(!result.ok && result.error.kind === "transport");
  });

  test("usage that nobody reported, or in a form nobody knows, is absent", async () => {
    for (const reported of [null, {}, { input_tokens: 100 }, { input_tokens: "100", output_tokens: "7" }, { input_tokens: 100, output_tokens: -7 }]) {
      const { usage: seen } = await good(answer([message("x")], { usage: reported }));
      assert.equal(seen, undefined, JSON.stringify(reported));
    }
    assert.deepEqual((await good(answer([message("x")], { usage: { input_tokens: 9, output_tokens: 2 } }))).usage, { input: 9, output: 2, cacheRead: 0, cacheWrite: 0 });
  });

  test("another model that answers is found out", async () => {
    await using server = await openai(says([message('{"a":"x"}')], { model: "gpt-6-luna" }));
    const role = await callRole({ provider: at(server.url), system: "s", prompt: "p", output: { name: "x", schema: Strict({ a: Text }) } });
    assert.ok(!role.ok && role.failure.kind === "model_mismatch");
    const changed = answer([message("x")]).map((event) => (typeof event === "object" && event["type"] === "response.completed" ? { ...event, response: { ...(event["response"] as object), model: "gpt-6-luna" } } : event));
    assert.equal((await good(changed)).response.model, "unknown");
    assert.equal((await good(answer([message("x")], { model: "gpt-6.2-sol-2026-11-20" }))).response.model, "gpt-6.2-sol-2026-11-20");
  });

  test("HTTP errors are sorted by what can be done about them", async () => {
    const error = (code: string | null, type: string) => ({ error: { message: "why", type, code, param: null } });
    const cases: [number, object, string, boolean][] = [
      [400, error("model_not_supported", "invalid_request_error"), "invalid_request", false], [401, error("invalid_api_key", "invalid_request_error"), "auth", false], [403, error("misalignment_policy_violation", "invalid_request_error"), "content_policy", false],
      [429, error("rate_limit_exceeded", "requests"), "rate_limited", true], [429, error("credit_balance_exhausted", "insufficient_quota"), "quota", false], [500, error(null, "server_error"), "server_error", true], [503, error("server_is_overloaded", "server_error"), "server_error", true],
    ];
    for (const [status, body, kind, retryable] of cases) {
      await using server = await serve(json(status, body, { "retry-after-ms": "1500" }));
      const result = await collect(respond(at(server.url), ask, once));
      assert.ok(!result.ok);
      assert.deepEqual([result.error.kind, result.error.retryable, result.error.status, result.error.retryAfterMs], [kind, retryable, status, 1_500], JSON.stringify(body));
      assert.equal(server.seen.length, 1, "the SDK must not retry by itself");
    }
  });
});
