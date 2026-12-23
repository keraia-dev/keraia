// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type Message, type ModelRequest, type Provider, type StreamEvent, type StreamOptions, type Time, collect, createProvider, respond, systemTime } from "../src/index.ts";
import { type Answer, type SseEvent, json, serve, sse } from "./support/server.ts";

const KEY = "sk-ant-api03-TESTKEY0123456789";
const env = { ANTHROPIC_API_KEY: KEY };
const at = (url: string, model = "claude-opus-5-6", more = {}): Provider => createProvider({ provider: "anthropic", model, base_url: url, api_key_env: "ANTHROPIC_API_KEY", ...more }, { env });
const ask: ModelRequest = { system: "You write.", messages: [{ role: "user", text: "Go" }] };
const once = { retry: { maxRetries: 0 } };
const read = { name: "read", description: "Read a source", parameters: { type: "object", properties: { source: { type: "string", minLength: 1 }, page: { type: "integer" } }, required: ["source"], additionalProperties: false } };

const start = (model = "claude-opus-5-6"): SseEvent => ({ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 20, cache_creation_input_tokens: 300, cache_read_input_tokens: 4000, output_tokens: 1 } } });
const block = (index: number, content_block: object, ...deltas: object[]): SseEvent[] => [
  { type: "content_block_start", index, content_block }, ...deltas.map((delta) => ({ type: "content_block_delta", index, delta })), { type: "content_block_stop", index },
];
const text = (index: number, ...parts: string[]) => block(index, { type: "text", text: "" }, ...parts.map((part) => ({ type: "text_delta", text: part })));
const tool = (index: number, id: string, ...parts: string[]) => block(index, { type: "tool_use", id, name: "read", input: {} }, ...parts.map((partial_json) => ({ type: "input_json_delta", partial_json })));
const end = (stop_reason: string): SseEvent[] => [{ type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 42 } }, { type: "message_stop" }];
const all = async (events: AsyncIterable<StreamEvent>) => { const seen: StreamEvent[] = []; for await (const event of events) seen.push(event); return seen; };

describe("anthropic", () => {
  test("reads text, reasoning, usage, model and response ID from the stream", async () => {
    await using server = await serve(sse([start(), { type: "ping" }, ...block(0, { type: "thinking", thinking: "", signature: "" }, { type: "thinking_delta", thinking: "Hm" }, { type: "signature_delta", signature: "SIG" }), ...text(1, "Hel", "lo"), ...end("end_turn")]));
    const events = await all(at(server.url).stream(ask));
    const usage = (output: number) => ({ type: "usage", usage: { input: 20, output, cacheRead: 4000, cacheWrite: 300 } });
    assert.deepEqual(events.slice(0, -1), [
      { type: "response_meta", model: "claude-opus-5-6", family: "anthropic/claude", responseId: "msg_1" }, usage(1),
      { type: "reasoning_delta", text: "Hm" }, { type: "text_delta", text: "Hel" }, { type: "text_delta", text: "lo" }, usage(42),
    ]);
    const stop = events.at(-1)!;
    assert.ok(stop.type === "stop" && stop.reason === "end");
    assert.deepEqual(stop.native, { provider: "anthropic", content: [{ type: "thinking", thinking: "Hm", signature: "SIG" }, { type: "text", text: "Hello" }] });
    assert.equal(JSON.parse(stop.raw).stop_reason, "end_turn");
  });

  test("sends the request the documentation asks for, with at most four cache points", async () => {
    await using server = await serve(sse([start(), ...text(0, "x"), ...end("end_turn")]));
    const messages: Message[] = [
      { role: "user", text: "Go" },
      { role: "assistant", text: "", toolCalls: [], native: { provider: "anthropic", content: [{ type: "thinking", thinking: "", signature: "SIG" }, { type: "tool_use", id: "t1", name: "read", input: { source: "a" } }] } },
      { role: "tool", results: [{ id: "t1", text: "found" }, { id: "t2", text: "cut off", isError: true }] },
    ];
    await collect(respond(at(server.url), { system: "You write.", messages, tools: [read, { ...read, name: "read2" }], cacheKey: "s1", effort: "high" }, once));
    const { body, path } = server.seen[0]!;
    const cache = { cache_control: { type: "ephemeral" } };
    const input_schema = { type: "object", properties: { source: { type: "string", description: "(minLength: 1)" }, page: { type: "integer" } }, required: ["source"], additionalProperties: false };
    assert.equal(path, "/v1/messages");
    assert.deepEqual(body, {
      model: "claude-opus-5-6", max_tokens: 128_000, stream: true,
      system: [{ type: "text", text: "You write.", ...cache }],
      messages: [
        { role: "user", content: [{ type: "text", text: "Go" }] },
        { role: "assistant", content: [{ type: "thinking", thinking: "", signature: "SIG" }, { type: "tool_use", id: "t1", name: "read", input: { source: "a" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "found" }] }, { type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "cut off" }], is_error: true, ...cache }] },
      ],
      tools: [{ name: "read", description: "Read a source", input_schema, strict: true }, { name: "read2", description: "Read a source", input_schema, strict: true, ...cache }],
      tool_choice: { type: "auto" }, thinking: { type: "adaptive", display: "summarized" }, output_config: { effort: "high" },
    });
    assert.ok(JSON.stringify(body).split("cache_control").length - 1 <= 4);
    await collect(respond(at(server.url, "claude-opus-5-6", { capabilities: { prompt_cache: false } }), { ...ask, tools: [read], cacheKey: "s1" }, once));
    assert.ok(!JSON.stringify(server.seen[1]!.body).includes("cache_control"));
  });

  test("a structured answer uses output_config, and a turn of another provider is retold without its private parts", async () => {
    await using server = await serve(sse([start("claude-haiku-4-5-20251001"), ...text(0, '{"source":"a"}'), ...end("end_turn")]));
    await collect(respond(at(server.url, "claude-haiku-4-5"), { system: "", output: { name: "x", schema: read.parameters }, messages: [
      { role: "user", text: "Go" }, { role: "assistant", text: "Reading", toolCalls: [{ id: "c", name: "read", arguments: { source: "a" } }], native: { provider: "openai-chat", content: { secret: 1 } } }, { role: "tool", results: [{ id: "c", text: "ok" }] },
    ] }, once));
    const { body } = server.seen[0]!;
    assert.equal(body["output_config"].format.type, "json_schema");
    assert.equal("thinking" in body || "system" in body || "tools" in body, false);
    assert.deepEqual(body["messages"][1].content, [{ type: "text", text: "Reading" }, { type: "tool_use", id: "c", name: "read", input: { source: "a" } }]);
  });

  test("tool calls come only from complete JSON in a response that ended with tool_use", async () => {
    const run = async (events: SseEvent[]) => {
      await using server = await serve(sse([start(), ...events]));
      const result = await collect(respond(at(server.url), { ...ask, tools: [read] }, once));
      assert.ok(result.ok);
      return result.response;
    };
    const good = await run([...text(0, "Reading"), ...tool(1, "t1", "", '{"sour', 'ce":"a"}'), ...tool(2, "t2", '{"source":"b","page":2}'), ...end("tool_use")]);
    assert.deepEqual(good.toolCalls, [{ id: "t1", name: "read", arguments: { source: "a" } }, { id: "t2", name: "read", arguments: { source: "b", page: 2 } }]);
    assert.equal(good.stop, "tool_use");

    const cut = await run([...tool(0, "t1", '{"source":"a"}'), ...tool(1, "t2", '{"source":"the first ha'), ...end("max_tokens")]);
    assert.deepEqual([cut.stop, cut.toolCalls, cut.discarded.map(({ id, reason }) => `${id} ${reason}`)], ["length", [], ["t1 truncated", "t2 truncated"]]);
    // The turn can still be sent back: every tool_use block has an object as input.
    assert.deepEqual((cut.native?.content as { input: unknown }[]).map(({ input }) => input), [{}, {}]);

    const broken = await run([...tool(0, "t1", '{"source":"a"'), ...end("tool_use")]);
    assert.deepEqual([broken.toolCalls, broken.discarded], [[], [{ id: "t1", name: "read", reason: "invalid_json" }]]);

    const refused = await run([...tool(0, "t1", '{"source":"a"}'), ...end("refusal")]);
    assert.deepEqual([refused.stop, refused.toolCalls.length], ["refusal", 0]);
  });

  test("events that contradict each other are malformed, never half an answer", async () => {
    const cases: Record<string, SseEvent[]> = {
      "an answer that begins within another": [start(), ...text(0, "x"), start("claude-haiku-5-5"), ...text(0, "y"), ...end("end_turn")],
      "text for a block that never began": [start(), { type: "content_block_delta", index: 3, delta: { type: "text_delta", text: "x" } }, ...end("end_turn")],
      "text for a block of another kind": [start(), ...block(0, { type: "tool_use", id: "t", name: "read", input: {} }, { type: "text_delta", text: "x" }), ...end("tool_use")],
      "a block that begins twice": [start(), ...tool(0, "t1", '{"source":"a"}'), ...tool(0, "t2", '{"source":"b"}'), ...end("tool_use")],
    };
    for (const [name, events] of Object.entries(cases)) {
      await using server = await serve(sse(events));
      const result = await collect(respond(at(server.url), ask, once));
      assert.ok(!result.ok && result.error.kind === "malformed_output", `${name}: ${JSON.stringify(result)}`);
    }
    // What comes after the end belongs to no answer.
    await using server = await serve(sse([start(), ...text(0, "x"), ...end("end_turn"), start("claude-haiku-5-5"), ...text(0, "y"), ...end("end_turn")]));
    const first = await collect(respond(at(server.url), ask, once));
    assert.ok(first.ok);
    assert.deepEqual([first.response.text, first.response.model], ["x", "claude-opus-5-6"]);
  });

  test("missing usage is absent, and no reason to lose the answer", async () => {
    await using server = await serve(sse([{ type: "message_start", message: { id: "m", model: "claude-opus-5-6", content: [] } }, ...text(0, "x"), { type: "message_delta", delta: { stop_reason: "end_turn" } }, { type: "message_stop" }]));
    const result = await collect(respond(at(server.url), ask, once));
    assert.ok(result.ok && result.response.text === "x");
    assert.equal(result.usage, undefined);
  });

  // Ollama speaks this protocol too, and cuts a long prompt here as it does in the other one.
  test("an answer to a prompt that the server has cut is an error here as well", async () => {
    const answer = [start(), ...text(0, "yes"), ...end("end_turn")]; // 4,320 tokens read
    const send = async (words: number) => {
      await using server = await serve(sse(answer));
      return await collect(respond(at(server.url), { ...ask, messages: [{ role: "user", text: "word ".repeat(words) }] }, once));
    };
    const cut = await send(9_000);
    assert.ok(!cut.ok && cut.error.kind === "invalid_request" && cut.error.detail.includes("4320"));
    assert.ok((await send(4_000)).ok);
  });

  test("a stop reason that means no usable answer, or that is unknown, is malformed output", async () => {
    for (const reason of ["schema_enforcement_failed", "pause_turn", "something_new", "toString", "constructor"]) {
      await using server = await serve(sse([start(), ...text(0, "{"), ...end(reason)]));
      const result = await collect(respond(at(server.url), ask, once));
      assert.ok(!result.ok && result.error.kind === "malformed_output" && result.raw?.includes(reason), reason);
    }
  });

  test("a stream that fails or breaks in the middle is an error", async () => {
    const half = [start(), ...text(0, "The effect was not")];
    const cases: [Parameters<typeof serve>[0], string][] = [
      [sse([...half, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }]), "server_error"],
      [sse([...half, { type: "error", error: { type: "rate_limit_error", message: "Slow down" } }]), "rate_limited"],
      [sse(half), "transport"], [sse(half, "cut"), "transport"], [sse([...half, end("end_turn")[0]!]), "transport"], [sse([]), "transport"],
    ];
    for (const [answer, kind] of cases) {
      await using server = await serve(answer);
      const result = await collect(respond(at(server.url), ask, once));
      assert.ok(!result.ok);
      assert.deepEqual([result.error.kind, result.error.retryable], [kind, true]);
    }
  });

  test("HTTP errors are sorted by what can be done about them", async () => {
    const error = (type: string, details?: object) => ({ type: "error", error: { type, message: "why", ...(details && { details }) }, request_id: "req_1" });
    const cases: [number, object, string, boolean][] = [
      [400, error("invalid_request_error"), "invalid_request", false], [401, error("authentication_error"), "auth", false], [403, error("permission_error"), "auth", false],
      [402, error("billing_error"), "quota", false], [404, error("not_found_error"), "invalid_request", false], [413, error("request_too_large"), "invalid_request", false],
      [429, error("rate_limit_error"), "rate_limited", true], [429, error("rate_limit_error", { error_code: "enforced_spend_limit_reached" }), "quota", false],
      [500, error("api_error"), "server_error", true], [504, error("timeout_error"), "timeout", true], [529, error("overloaded_error"), "server_error", true], [503, {}, "server_error", true],
    ];
    for (const [status, body, kind, retryable] of cases) {
      await using server = await serve(json(status, body, { "retry-after": "3" }));
      const result = await collect(respond(at(server.url), ask, once));
      assert.ok(!result.ok);
      assert.deepEqual([result.error.kind, result.error.retryable, result.error.status, result.error.retryAfterMs], [kind, retryable, status, 3_000], `${status}`);
      assert.equal(server.seen.length, 1, "the SDK must not retry by itself");
    }
  });

  test("pings keep a stream alive while the model thinks, silence does not", async () => {
    const thinking = (ping: string): Answer => (response) => {
      sse([start()], "hold")(response, { path: "", headers: {}, body: {} });
      let sent = 0;
      const timer = setInterval(() => {
        sent += 1;
        if (sent < 10) return void response.write(ping);
        clearInterval(timer);
        response.end([...text(0, "x"), ...end("end_turn")].map((event) => `event: ${String((event as { type: string }).type)}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
      }, 40);
    };
    const patient = async (answer: Answer, options: StreamOptions = { patience: { gapMs: 200 } }) => {
      await using server = await serve(answer);
      return await collect(respond(createProvider({ provider: "anthropic", model: "claude-opus-5-6", base_url: server.url, api_key_env: "ANTHROPIC_API_KEY" }, { env, ...options }), ask, once));
    };
    const ping = 'event: ping\ndata: {"type":"ping"}\n\n';
    assert.ok((await patient(thinking(ping))).ok);
    const silent = await patient(thinking(""));
    assert.ok(!silent.ok && silent.error.kind === "timeout");
    // Nor do pings alone, for ever. Here an hour takes 360 ms, and no pause between two pings is too long.
    const hasty: Time = { ...systemTime, monotonic: () => systemTime.monotonic() * 10_000, after: (ms, task) => systemTime.after(ms / 10_000, task) };
    const endless = await patient((response, seen) => {
      sse([start()], "hold")(response, seen);
      const timer = setInterval(() => response.write(ping), 10);
      response.on("close", () => clearInterval(timer));
    }, { time: hasty, patience: { firstByteMs: 3_000_000, gapMs: 3_000_000 } });
    assert.ok(!endless.ok && endless.error.kind === "timeout");
  });

  test("no limit of the SDK comes before ours", async () => {
    const real = globalThis.setTimeout;
    const limits: number[] = [];
    globalThis.setTimeout = ((run: () => void, ms = 0, ...rest: []) => { limits.push(ms); return real(run, ms, ...rest); }) as typeof setTimeout;
    try {
      await using server = await serve(sse([start(), ...text(0, "x"), ...end("end_turn")]));
      assert.ok((await collect(respond(at(server.url), ask, once))).ok);
    } finally {
      globalThis.setTimeout = real;
    }
    assert.ok(limits.some((ms) => ms > 119_000 && ms <= 120_000), "our own limit must be among them");
    assert.deepEqual(limits.filter((ms) => ms > 10_000 && ms < 59_000), []);
    // Longer than a timer can wait, a limit would fire at once.
    assert.deepEqual(limits.filter((ms) => ms > 2 ** 31 - 1), []);
  });

  test("cancelling at any point stops the answer there and closes the connection", async () => {
    const answer = [start(), ...text(0, "Hel", "lo"), ...end("end_turn")];
    for (let point = 0; point < 6; point += 1) {
      await using server = await serve(sse(answer, "hold"));
      const controller = new AbortController();
      const seen: StreamEvent[] = [];
      for await (const event of at(server.url).stream(ask, controller.signal)) {
        if (seen.length === point) controller.abort();
        seen.push(event);
      }
      // The sixth event is the end itself: the server holds the connection open, but the answer is complete.
      const stop = seen.at(-1)!;
      assert.equal(seen.length, Math.min(point + 2, 6));
      assert.ok(stop.type === "stop" && (point < 5 ? stop.reason === "error" && stop.error.kind === "aborted" : stop.reason === "end"));
      await server.hungUp;
    }
  });
});
