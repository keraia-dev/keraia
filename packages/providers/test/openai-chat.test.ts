// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Strict, Text } from "@keraia/schema";
import { type ModelRequest, type Provider, type StreamEvent, callRole, collect, createProvider, respond } from "../src/index.ts";
import { type Answer, type SseEvent, json, serve, sse } from "./support/server.ts";

const local = { tools: true, structured_output: "json_schema", context_window: 32_768, max_output: 2_048, sampling_params: true } as const;
const at = (url: string, model = "qwen3:32b", capabilities: object = local): Provider => createProvider({ provider: "openai-chat", model, base_url: `${url}/v1`, capabilities }, { env: {} });
const ask: ModelRequest = { system: "You write.", messages: [{ role: "user", text: "Go" }] };
const once = { retry: { maxRetries: 0 } };
const read = { name: "read", description: "Read a source", parameters: { type: "object", properties: { source: { type: "string" } }, required: ["source"], additionalProperties: false } };
const withTool: ModelRequest = { ...ask, tools: [read] };

const chunk = (delta: object | null, finish_reason: string | null = null, more = {}): SseEvent => ({ id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: "qwen3:32b", choices: delta ? [{ index: 0, delta, finish_reason }] : [], ...more });
const usage = chunk(null, null, { usage: { prompt_tokens: 100, completion_tokens: 7, total_tokens: 107, prompt_tokens_details: { cached_tokens: 60 } } });
const run = async (events: readonly SseEvent[], request = ask) => {
  await using server = await serve(sse(events));
  const result = await collect(respond(at(server.url), request, once));
  return { result, body: server.seen[0]!.body };
};

describe("openai-chat", () => {
  test("reads text, reasoning, usage, model and response ID from the stream", async () => {
    await using server = await serve(sse([chunk({ role: "assistant", content: "" }), chunk({ reasoning_content: "Hm" }), chunk({ content: "Hel" }), chunk({ content: "lo" }), chunk({}, "stop"), usage, "[DONE]"]));
    const events: StreamEvent[] = [];
    for await (const event of at(server.url).stream(ask)) events.push(event);
    assert.deepEqual(events.slice(0, -1), [
      { type: "response_meta", model: "qwen3:32b", family: "alibaba/qwen", responseId: "chatcmpl-1" }, { type: "reasoning_delta", text: "Hm" }, { type: "text_delta", text: "Hel" }, { type: "text_delta", text: "lo" },
      { type: "usage", usage: { input: 40, output: 7, cacheRead: 60, cacheWrite: 0 } },
    ]);
    const stop = events.at(-1)!;
    assert.ok(stop.type === "stop" && stop.reason === "end");
    assert.equal(JSON.parse(stop.raw).choices[0].message.content, "Hello");
  });

  test("keeps the name of the host that a gateway gives, and invents none", async () => {
    const rawOf = async (more: object) => { const { result } = await run([chunk({ content: "x" }), { ...(chunk({}, "stop") as object), ...more }, "[DONE]"], ask); assert.ok(result.ok); return JSON.parse(result.response.raw) as { provider?: unknown }; };
    assert.equal((await rawOf({ provider: "DeepInfra" })).provider, "DeepInfra");
    for (const more of [{}, { provider: 7 }, { provider: "" }]) assert.ok(!("provider" in await rawOf(more)));
  });

  test("sends a compatible endpoint only what every server knows", async () => {
    const { body } = await run([chunk({ content: "x" }), chunk({}, "stop"), "[DONE]"], {
      system: "You write.", tools: [read], temperature: 0, cacheKey: "s1", messages: [
        { role: "user", text: "Go" }, { role: "assistant", text: "", toolCalls: [{ id: "c1", name: "read", arguments: { source: "a" } }] }, { role: "tool", results: [{ id: "c1", text: "found" }, { id: "c2", text: "cut", isError: true }] },
      ],
    });
    assert.deepEqual(body, {
      model: "qwen3:32b", stream: true, stream_options: { include_usage: true }, max_tokens: 2_048, temperature: 0, tool_choice: "auto",
      messages: [
        { role: "system", content: "You write." }, { role: "user", content: "Go" },
        { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: '{"source":"a"}' } }] },
        { role: "tool", tool_call_id: "c1", content: "found" }, { role: "tool", tool_call_id: "c2", content: "Error: cut" },
      ],
      tools: [{ type: "function", function: { name: "read", description: "Read a source", parameters: read.parameters } }],
    });
  });

  test("a structured answer uses response_format, and GPT models get their tools that way", async () => {
    await using server = await serve(sse([chunk({ content: '{"text":"Reading","tool_calls":[{"name":"read","arguments":{"source":"a"}}]}' }, null, { model: "gpt-6.2-sol" }), chunk({}, "stop", { model: "gpt-6.2-sol" }), "[DONE]"]));
    const result = await collect(respond(at(server.url, "gpt-6.2-sol", {}), withTool, once));
    assert.ok(result.ok);
    assert.deepEqual([result.response.stop, result.response.text, result.response.toolCalls], ["tool_use", "Reading", [{ id: "chatcmpl-1/0", name: "read", arguments: { source: "a" } }]]);
    const { body } = server.seen[0]!;
    assert.equal("tools" in body, false);
    assert.deepEqual([body["response_format"].type, body["response_format"].json_schema.strict, body["response_format"].json_schema.schema.required], ["json_schema", true, ["text", "tool_calls"]]);
  });

  test("tool calls come only from complete JSON in a response that ended to call tools", async () => {
    const call = (index: number, id: string | undefined, args: string) => ({ tool_calls: [{ index, ...(id && { id, type: "function" }), function: { ...(id && { name: "read" }), arguments: args } }] });
    const good = (await run([chunk(call(0, "c1", '{"sou')), chunk(call(0, undefined, 'rce":"a"}')), chunk(call(1, "c2", '{"source":"b"}')), chunk({}, "tool_calls"), usage, "[DONE]"], withTool)).result;
    assert.ok(good.ok);
    assert.deepEqual(good.response.toolCalls, [{ id: "c1", name: "read", arguments: { source: "a" } }, { id: "c2", name: "read", arguments: { source: "b" } }]);

    // Ollama and others finish a call with `stop`, and some send no call ID.
    const loose = (await run([chunk({ tool_calls: [{ index: 0, function: { name: "read", arguments: '{"source":"a"}' } }] }), chunk({}, "stop"), "[DONE]"], withTool)).result;
    assert.ok(loose.ok);
    assert.deepEqual([loose.response.stop, loose.response.toolCalls], ["tool_use", [{ id: "call-0", name: "read", arguments: { source: "a" } }]]);

    const cut = (await run([chunk(call(0, "c1", '{"source":"the fi')), chunk({}, "length"), "[DONE]"], withTool)).result;
    assert.ok(cut.ok);
    assert.deepEqual([cut.response.stop, cut.response.toolCalls, cut.response.discarded], ["length", [], [{ id: "c1", name: "read", reason: "truncated" }]]);
  });

  test("calls are put together however a server numbers their parts", async () => {
    type Part = { index?: number; id?: string; name?: string; args?: unknown };
    const parts = (...list: Part[]) => list.map(({ index, id, name, args }) => chunk({ tool_calls: [{ ...(index !== undefined && { index }), ...(id !== undefined && { id }), type: "function", function: { ...(name !== undefined && { name }), ...(args !== undefined && { arguments: args }) } }] }));
    const calls = async (list: Part[]) => {
      const { result } = await run([...parts(...list), chunk({}, "tool_calls"), "[DONE]"], withTool);
      assert.ok(result.ok, JSON.stringify(result));
      const ids = [...result.response.toolCalls, ...result.response.discarded].map(({ id }) => id);
      assert.ok(ids.every((id) => id !== "") && new Set(ids).size === ids.length, `every call needs an ID of its own: ${ids.join()}`);
      return [result.response.toolCalls.map((call) => (call.arguments as { source: string }).source).join(""), result.response.discarded.length];
    };
    const [a, b] = ['{"source":"a"}', '{"source":"b"}'];
    const cases: Record<string, Part[]> = {
      interleaved: [{ index: 0, id: "x", name: "read", args: '{"source":' }, { index: 1, id: "y", name: "read", args: '{"source":' }, { index: 0, args: '"a"}' }, { index: 1, args: '"b"}' }],
      "one index for all": [{ index: 0, id: "x", name: "read", args: a }, { index: 0, id: "y", name: "read", args: b }],
      "one index for all, no IDs": [{ index: 0, name: "read", args: a }, { index: 0, name: "read", args: b }],
      "no index": [{ id: "x", name: "read", args: '{"source":' }, { args: '"a"}' }, { id: "y", name: "read", args: b }],
      "no index, interleaved": [{ id: "x", name: "read", args: '{"source":' }, { id: "y", name: "read", args: b }, { id: "x", args: '"a"}' }],
      "neither index nor ID": [{ name: "read", args: a }, { name: "read", args: b }],
      "the same ID twice": [{ index: 0, id: "x", name: "read", args: a }, { index: 1, id: "x", name: "read", args: b }],
      "a name on every part": [{ index: 0, id: "x", name: "read", args: '{"source":' }, { index: 0, id: "x", name: "read", args: '"a"}' }, { index: 1, id: "y", name: "read", args: b }],
      "a new ID on every part": [{ index: 0, id: "x1", name: "read", args: '{"source":' }, { index: 0, id: "x2", args: '"a"}' }, { index: 1, id: "y1", name: "read", args: b }],
      "arguments as an object": [{ index: 0, id: "x", name: "read", args: { source: "a" } }, { index: 1, id: "y", name: "read", args: b }],
    };
    for (const [name, list] of Object.entries(cases)) assert.deepEqual(await calls(list), ["ab", 0], name);
    // Sent twice, a call must not run twice.
    assert.deepEqual(await calls([{ index: 0, id: "x", name: "read", args: a }, { index: 0, id: "x", name: "read", args: a }]), ["", 1]);
    const nameless = (await run([...parts({ index: 0, id: "x", args: a }), chunk({}, "tool_calls"), "[DONE]"], withTool)).result;
    assert.ok(!nameless.ok && nameless.error.kind === "malformed_output");
  });

  test("text in a form nobody knows is malformed, not text", async () => {
    for (const delta of [{ content: [{ type: "text", text: "Hello" }] }, { content: { text: "Hello" } }, { refusal: { text: "No" } }]) {
      const { result } = await run([chunk(delta), chunk({}, "stop"), "[DONE]"]);
      assert.ok(!result.ok && result.error.kind === "malformed_output", JSON.stringify(result));
    }
  });

  test("an answer under two names is from an unknown model", async () => {
    const events = (last: string) => [chunk({ content: '{"a":"x"}' }), chunk({}, "stop", { model: last }), "[DONE]"] as SseEvent[];
    const { result } = await run(events("small:1b"));
    assert.ok(result.ok);
    assert.deepEqual([result.response.model, result.response.family], ["unknown", "unknown"]);
    await using server = await serve(sse(events("small:1b")));
    const role = await callRole({ provider: at(server.url), system: "s", prompt: "p", output: { name: "x", schema: Strict({ a: Text }) } });
    assert.ok(!role.ok && role.failure.kind === "model_mismatch");
    // Some servers leave the name out of the last chunks.
    const silent = (await run(events(""))).result;
    assert.ok(silent.ok && silent.response.model === "qwen3:32b");
  });

  test("usage in a form nobody knows is absent", async () => {
    for (const reported of [{}, { prompt_tokens: 100 }, { prompt_tokens: "100", completion_tokens: "7" }, { prompt_tokens: 100, completion_tokens: -7 }]) {
      const { result } = await run([chunk({ content: "x" }), chunk({}, "stop"), chunk(null, null, { usage: reported }), "[DONE]"]);
      assert.deepEqual([result.ok, result.usage], [true, undefined], JSON.stringify(reported));
    }
  });

  // The numbers of Gemini 2.5 Pro, whose endpoint counts its reasoning only in the total.
  test("tokens that only the total counts were written by the model", async () => {
    const { result } = await run([chunk({ content: "x" }), chunk({}, "stop", { usage: { completion_tokens: 102, prompt_tokens: 758, total_tokens: 1_725 } }), "[DONE]"]);
    assert.deepEqual(result.usage, { input: 758, output: 967, cacheRead: 0, cacheWrite: 0 });
  });

  test("refusals, filters and unknown endings are never an ordinary end", async () => {
    const refused = (await run([chunk({ refusal: "I can't" }), chunk({}, "stop"), "[DONE]"])).result;
    assert.ok(refused.ok && refused.response.stop === "refusal");
    const filtered = (await run([chunk({ content: "Half" }), chunk({}, "content_filter"), "[DONE]"])).result;
    assert.ok(filtered.ok && filtered.response.stop === "refusal");
    const unknown = (await run([chunk({ content: "Half" }), chunk({}, "whatever"), "[DONE]"])).result;
    assert.ok(!unknown.ok && unknown.error.kind === "malformed_output");
  });

  test("a stream that breaks, or never says that it finished, is an error", async () => {
    for (const events of [[], [chunk({ content: "Half" })], [chunk({ content: "Half" }), "[DONE]"]] as SseEvent[][]) {
      const { result } = await run(events);
      assert.ok(!result.ok && result.error.kind === "transport", JSON.stringify(events));
    }
    await using server = await serve(sse([chunk({ content: "Half" })], "cut"));
    const result = await collect(respond(at(server.url), ask, once));
    assert.ok(!result.ok && result.error.kind === "transport");
  });

  test("an error inside a stream is sorted by its number, if it has one", async () => {
    for (const [code, kind, retryable] of [[400, "invalid_request", false], [401, "auth", false], [402, "quota", false], [429, "rate_limited", true], [502, "server_error", true], ["insufficient_quota", "quota", false]] as const) {
      const { result } = await run([chunk({ content: "Half" }), chunk({}, "error", { error: { code, message: "why" } })]);
      assert.ok(!result.ok);
      assert.deepEqual([result.error.kind, result.error.retryable], [kind, retryable], String(code));
    }
  });

  test("an answer without the last line of the protocol was cut off, although it has its finish reason", async () => {
    const events = [chunk({ content: "The effect was not" }), chunk({}, "stop")];
    const cut = (await run(events)).result;
    assert.ok(!cut.ok && cut.error.kind === "transport");
    // Words in the text are not the line.
    const said = (await run([chunk({ content: "\ndata: [DONE]\n" }), chunk({}, "stop")])).result;
    assert.ok(!said.ok && said.error.kind === "transport");
    assert.ok((await run([...events, "[DONE]"])).result.ok);
  });

  test("a response that never ends is broken off", { timeout: 30_000 }, async () => {
    const endless: Answer = (response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      const lines = `data: ${JSON.stringify(chunk({ content: "x".repeat(1_000) }))}\n\n`.repeat(50);
      const pump = () => { while (!response.destroyed && response.write(lines)); };
      response.on("drain", pump);
      pump();
    };
    await using server = await serve(endless);
    const result = await collect(respond(at(server.url), { ...ask, maxOutput: 100 }, once));
    assert.ok(!result.ok && result.error.kind === "timeout");
    await server.hungUp;
  });

  test("comments and pings keep a stream alive, silence does not", async () => {
    const trickle = (line: string): Answer => (response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      let sent = 0;
      const timer = setInterval(() => {
        sent += 1;
        if (sent < 10) return void response.write(line);
        clearInterval(timer);
        response.end(`data: ${JSON.stringify(chunk({ content: "x" }))}\n\ndata: ${JSON.stringify(chunk({}, "stop"))}\n\ndata: [DONE]\n\n`);
      }, 40);
    };
    const patient = async (line: string) => {
      await using server = await serve(trickle(line));
      const provider = createProvider({ provider: "openai-chat", model: "qwen3:32b", base_url: `${server.url}/v1`, capabilities: local }, { env: {}, patience: { firstByteMs: 200, gapMs: 200 } });
      return await collect(respond(provider, ask, once));
    };
    assert.ok((await patient(": still thinking\n\n")).ok);
    const silent = await patient("");
    assert.ok(!silent.ok && silent.error.kind === "timeout");
  });

  test("HTTP errors are sorted by what can be done about them", async () => {
    const error = (code: string | null, type: string) => ({ error: { message: "why", type, code, param: null } });
    const cases: [number, object, string, boolean, Record<string, string>?][] = [
      [400, error("invalid_value", "invalid_request_error"), "invalid_request", false], [401, error("invalid_api_key", "invalid_request_error"), "auth", false], [404, error("model_not_found", "invalid_request_error"), "invalid_request", false],
      [403, error("misalignment_policy_violation", "invalid_request_error"), "content_policy", false], [400, error("content_policy_violation", "invalid_request_error"), "content_policy", false],
      [429, error("rate_limit_exceeded", "requests"), "rate_limited", true], [429, error("insufficient_quota", "insufficient_quota"), "quota", false], [429, error("project_spend_limit_exceeded", "x"), "quota", false],
      [500, error(null, "server_error"), "server_error", true], [503, { error: "loading model" }, "server_error", true], [503, error(null, "server_error"), "server_error", false, { "x-should-retry": "false" }],
    ];
    for (const [status, body, kind, retryable, headers = {}] of cases) {
      await using server = await serve(json(status, body, { "retry-after-ms": "1500", ...headers }));
      const result = await collect(respond(at(server.url), ask, once));
      assert.ok(!result.ok);
      assert.deepEqual([result.error.kind, result.error.retryable, result.error.status, result.error.retryAfterMs], [kind, retryable, status, 1_500], JSON.stringify(body));
      assert.equal(server.seen.length, 1, "the SDK must not retry by itself");
    }
  });

  test("retries after a real rate limit and reports both attempts", async () => {
    await using server = await serve(json(429, {}, { "retry-after-ms": "5" }), sse([chunk({ content: "ok" }), chunk({}, "stop"), "[DONE]"]));
    const result = await collect(respond(at(server.url), ask, { retry: { baseMs: 1 } }));
    assert.ok(result.ok && result.response.attempt === 2);
    assert.equal(server.seen.length, 2);
  });

  // Recorded from Ollama 0.40, which cuts a long prompt to half of its window, says nothing and answers. The vendors' own servers refuse one.
  test("an answer to a prompt that the server has cut is an error, whatever it says", async () => {
    const reported = (prompt_tokens: number, completion_tokens = 5) => [chunk({ content: "yes" }), chunk({}, "stop"), chunk(null, null, { usage: { prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens } }), "[DONE]"] as SseEvent[];
    const long: ModelRequest = { system: "You check claims.", messages: [{ role: "user", text: "word ".repeat(9_000) }] };
    const { result: cut } = await run(reported(2_050), long);
    assert.ok(!cut.ok && cut.error.kind === "invalid_request" && !cut.error.retryable && cut.error.detail.includes("2050"));
    assert.equal(cut.usage?.input, 2_050);
    assert.ok((await run(reported(9_011), long)).result.ok);
    // It also drops the beginning of a prompt while it writes, once both together no longer fit.
    const { result: moved } = await run(reported(32_000, 800));
    assert.ok(!moved.ok && moved.error.kind === "invalid_request" && moved.error.detail.includes("32768"));
    // What a tool found counts as well; what the model wrote itself may be left out, as templates do with old reasoning.
    const called = [chunk({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "read", arguments: "{}" } }] }), chunk({}, "tool_calls"), ...reported(2_050).slice(2)];
    await using server = await serve(sse(called));
    const events: StreamEvent[] = [];
    for await (const event of at(server.url).stream({ ...long, tools: [read] })) events.push(event);
    assert.deepEqual(events.map(({ type }) => type), ["response_meta", "usage", "stop"], "a call must not get out before it");
    const turn = (role: "assistant" | "tool"): ModelRequest => ({ ...withTool, messages: [{ role: "user", text: "Go" }, { role: "assistant", text: role === "assistant" ? "word ".repeat(9_000) : "", toolCalls: [{ id: "c1", name: "read", arguments: { source: "a" } }] }, { role: "tool", results: [{ id: "c1", text: role === "tool" ? "word ".repeat(9_000) : "found" }] }] });
    assert.ok(!(await run(reported(2_050), turn("tool"))).result.ok);
    assert.ok((await run(reported(2_050), turn("assistant"))).result.ok);
  });

  // Google's endpoint refuses a history without the signature of a call, and OpenRouter passes such things on as `reasoning_details`.
  test("what a server needs back goes back with the turn", async () => {
    const extra_content = { google: { thought_signature: "SIG" } };
    const details = (...reasoning_details: object[]) => chunk({ content: "", reasoning_details });
    const { result } = await run([
      details({ type: "reasoning.summary", summary: "First", index: 0 }), details({ type: "reasoning.summary", summary: " this", index: 0 }),
      details({ type: "reasoning.text", text: "H", format: "f", signature: null }), details({ type: "reasoning.text", text: "m" }), details({ type: "reasoning.text", text: "", signature: "S1" }), details({ type: "reasoning.text", text: "So", signature: "S2" }),
      details({ type: "reasoning.encrypted", id: "r1", data: "E1" }, { type: "reasoning.encrypted", id: "r2", data: "E2" }),
      chunk({ tool_calls: [{ id: "c1", type: "function", extra_content, function: { name: "read", arguments: '{"sou' } }] }), chunk({ tool_calls: [{ function: { arguments: 'rce":"a"}' } }] }),
      chunk({ tool_calls: [{ id: "c2", type: "function", function: { name: "read", arguments: '{"source":"b"}' } }] }), chunk({}, "tool_calls"), "[DONE]",
    ], withTool);
    assert.ok(result.ok);
    const call = (id: string, source: string) => ({ id, type: "function", function: { name: "read", arguments: JSON.stringify({ source }) } });
    const { body } = await run([chunk({ content: "x" }), chunk({}, "stop"), "[DONE]"], { ...withTool, messages: [...ask.messages, { role: "assistant", text: "", native: result.response.native! }, { role: "tool", results: [{ id: "c1", text: "found" }, { id: "c2", text: "found" }] }] });
    assert.deepEqual(body["messages"].find(({ role }: { role: string }) => role === "assistant"), {
      role: "assistant", content: "", tool_calls: [{ ...call("c1", "a"), extra_content }, call("c2", "b")],
      reasoning_details: [
        { type: "reasoning.summary", summary: "First this", index: 0 }, { type: "reasoning.text", text: "Hm", format: "f", signature: "S1" }, { type: "reasoning.text", text: "So", signature: "S2" },
        { type: "reasoning.encrypted", id: "r1", data: "E1" }, { type: "reasoning.encrypted", id: "r2", data: "E2" },
      ],
    });
  });

  // Ollama refuses a whole request when its history holds arguments that are not JSON.
  test("a turn with a broken call can go back into the history", async () => {
    const call = (args: string) => chunk({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "read", arguments: args } }] });
    for (const [args, finish] of [['{"source":"a', "length"], ['{"source":"a', "tool_calls"], ["", "tool_calls"]] as const) {
      const { result } = await run([call(args), chunk({}, finish), "[DONE]"], withTool);
      assert.ok(result.ok);
      const { body } = await run([chunk({ content: "x" }), chunk({}, "stop"), "[DONE]"], { ...withTool, messages: [...ask.messages, { role: "assistant", text: "", native: result.response.native! }, { role: "tool", results: [{ id: "c1", text: "It was cut off", isError: true }] }] });
      assert.deepEqual(body["messages"].find(({ role }: { role: string }) => role === "assistant").tool_calls, [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }]);
      assert.ok(args === "" || result.response.raw.includes("source"), "the record keeps what the model wrote");
    }
  });
});
