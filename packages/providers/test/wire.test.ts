// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { type Collected, type ModelRequest, type Provider, collect, createProvider, respond } from "../src/index.ts";
import type { SseEvent } from "./support/server.ts";

// A network can cut a stream into pieces at any byte, and cut it off at any byte. The answers are fed
// in without a socket, because every position is tried; what reads them are the official SDKs and our
// code. Real sockets are in anthropic.test.ts and openai-chat.test.ts.

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });

const wire = (events: readonly SseEvent[]) => new TextEncoder().encode(events.map((event) => `${typeof event === "object" && event["type"] ? `event: ${String(event["type"])}\n` : ""}data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`).join(""));
function arrive(parts: readonly Uint8Array[], broken = false): void {
  globalThis.fetch = (async () => new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      if (broken) controller.error(Object.assign(new TypeError("terminated"), { cause: Object.assign(new Error("closed"), { code: "UND_ERR_SOCKET" }) }));
      else controller.close();
    },
  }), { headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch;
}

const TEXT = "p < 0.05, \u00e9 \u4e2d \u2028 \\alpha";
const ARGUMENTS = '{"source":"s:\u4e2dab","page":2}';
const read = { name: "read", description: "Read", parameters: { type: "object", properties: { source: { type: "string" }, page: { type: "integer" } }, required: ["source", "page"], additionalProperties: false } };
const request: ModelRequest = { system: "s", messages: [{ role: "user", text: "q" }], tools: [read] };

const chunk = (delta: object | null, finish_reason: string | null = null, more = {}): SseEvent => ({ id: "c1", model: "qwen3:32b", choices: delta ? [{ index: 0, delta, finish_reason }] : [], ...more });
const block = (index: number, content_block: object, ...deltas: object[]): SseEvent[] => [{ type: "content_block_start", index, content_block }, ...deltas.map((delta) => ({ type: "content_block_delta", index, delta })), { type: "content_block_stop", index }];
const protocols: { name: string; provider: Provider; events: SseEvent[] }[] = [
  {
    name: "openai-chat",
    provider: createProvider({ provider: "openai-chat", model: "qwen3:32b", base_url: "http://127.0.0.1:1/v1", capabilities: { tools: true } }, { env: {} }),
    events: [
      chunk({ content: TEXT.slice(0, 11) }), chunk({ content: TEXT.slice(11) }), chunk({ tool_calls: [{ index: 0, id: "t1", function: { name: "read", arguments: ARGUMENTS.slice(0, 13) } }] }),
      chunk({ tool_calls: [{ index: 0, function: { arguments: ARGUMENTS.slice(13) } }] }), chunk({}, "tool_calls"), chunk(null, null, { usage: { prompt_tokens: 5, completion_tokens: 3 } }), "[DONE]",
    ],
  },
  {
    name: "anthropic",
    provider: createProvider({ provider: "anthropic", model: "claude-opus-5-6", base_url: "http://127.0.0.1:1" }, { env: { ANTHROPIC_API_KEY: "a-key-for-tests" } }),
    events: [
      { type: "message_start", message: { id: "m1", model: "claude-opus-5-6", content: [], usage: { input_tokens: 5, output_tokens: 1 } } }, ...block(0, { type: "text", text: "" }, { type: "text_delta", text: TEXT.slice(0, 11) }, { type: "text_delta", text: TEXT.slice(11) }), { type: "ping" },
      ...block(1, { type: "tool_use", id: "t1", name: "read", input: {} }, { type: "input_json_delta", partial_json: ARGUMENTS.slice(0, 13) }, { type: "input_json_delta", partial_json: ARGUMENTS.slice(13) }),
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 3 } }, { type: "message_stop" },
    ],
  },
];
const run = (provider: Provider): Promise<Collected> => collect(respond(provider, request, { retry: { maxRetries: 0 } }));
const said = (result: Collected) => { assert.ok(result.ok, JSON.stringify(result)); return { text: result.response.text, calls: result.response.toolCalls, stop: result.response.stop }; };

describe("a stream", { timeout: 120_000 }, () => {
  for (const { name, provider, events } of protocols) {
    const bytes = wire(events);
    const whole = { text: TEXT, calls: [{ id: "t1", name: "read", arguments: { source: "s:\u4e2dab", page: 2 } }], stop: "tool_use" };

    test(`split at any byte is read as the same answer (${name})`, async () => {
      for (let at = 0; at <= bytes.length; at += 1) {
        arrive([bytes.slice(0, at), bytes.slice(at)]);
        assert.deepEqual(said(await run(provider)), whole, `split at ${at}`);
      }
      arrive(Array.from(bytes, (byte) => Uint8Array.of(byte)));
      assert.deepEqual(said(await run(provider)), whole);
    });

    test(`cut off at any byte is an error that can be retried, or the whole answer (${name})`, async () => {
      for (const broken of [false, true]) {
        for (let at = 0; at < bytes.length; at += 1) {
          arrive([bytes.slice(0, at)], broken);
          const result = await run(provider);
          if (result.ok) assert.deepEqual(said(result), whole, `cut off at ${at}`);
          else assert.deepEqual([result.error.kind, result.error.retryable], ["transport", true], `cut off at ${at}`);
        }
      }
    });
  }
});
