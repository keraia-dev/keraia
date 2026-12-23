// SPDX-License-Identifier: AGPL-3.0-only

// A provider wants its own turn back unchanged. The adapter that received it knows the turn; the loop makes it again from
// the recorded answer. Both have to be the same.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { type ModelConfig, collect, createProvider } from "@keraia/providers";
import * as google from "../../../providers/test/protocols/google.ts";
import * as responses from "../../../providers/test/protocols/openai.ts";
import { type SseEvent, serve, sse } from "../../../providers/test/support/server.ts";
import { nativeTurn } from "../../src/loop/native.ts";

const tools = [{ name: "find", description: "Find", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false } }];
const request = { system: "You write.", messages: [{ role: "user" as const, text: "Go" }], tools };

const anthropic = (calls: { id: string; json: string }[]): SseEvent[] => {
  const blocks = [
    { start: { type: "thinking", thinking: "", signature: "" }, deltas: [{ type: "thinking_delta", thinking: "First I look." }, { type: "signature_delta", signature: "c2lnbmF0dXJl" }] },
    { start: { type: "redacted_thinking", data: "ZGF0YQ==" }, deltas: [] },
    { start: { type: "text", text: "" }, deltas: [{ type: "text_delta", text: "Looking " }, { type: "text_delta", text: "now." }] },
    { start: { type: "text", text: "" }, deltas: [] },
    ...calls.map(({ id, json }) => ({ start: { type: "tool_use", id, name: "find", input: {} }, deltas: [{ type: "input_json_delta", partial_json: json }] })),
  ];
  return [
    { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 4_000, output_tokens: 1 } } },
    ...blocks.flatMap(({ start, deltas }, index) => [{ type: "content_block_start", index, content_block: start }, ...deltas.map((delta) => ({ type: "content_block_delta", index, delta })), { type: "content_block_stop", index }]),
    { type: "message_delta", delta: { stop_reason: calls.length > 0 ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 42 } }, { type: "message_stop" },
  ];
};
const openai = (calls: { id: string; json: string }[]): SseEvent[] => {
  const chunk = (delta: object, finish: string | null = null) => ({ id: "c1", object: "chat.completion.chunk", created: 1, model: "gpt-6.2-sol", choices: [{ index: 0, delta, finish_reason: finish }] });
  return [
    chunk({ role: "assistant", content: "Looking " }), chunk({ content: "now." }),
    ...calls.map(({ id, json }, index) => chunk({ tool_calls: [{ index, id, type: "function", function: { name: "find", arguments: json } }] })),
    chunk({}, calls.length > 0 ? "tool_calls" : "stop"), "[DONE]",
  ];
};
/** Google sends arguments as an object, so a call that is not JSON cannot come from there. */
const gemini = (calls: { id: string; json: string }[]): SseEvent[] => [
  google.chunk([{ text: "First I look.", thought: true }]), google.chunk([{ text: "Looking " }]), google.chunk([{ text: "now." }, { text: "", thoughtSignature: "VEVYVA==" }]),
  google.stop(calls.map(({ id, json }, index) => ({ functionCall: { ...(id && { id }), name: "find", args: json.endsWith("}") ? JSON.parse(json) : {} }, ...(index === 0 && { thoughtSignature: "T05F" }) }))),
];
const responsesItems = (calls: { id: string; json: string }[]): SseEvent[] => responses.answer([
  responses.reasoning("First I look."), responses.message("Looking now."), ...calls.map(({ id, json }, index) => responses.call(id, { id: `fc_${index}`, call_id: id, name: "find", arguments: json })),
]);

const vendors: [provider: string, events: typeof anthropic, config: (url: string) => ModelConfig][] = [
  ["anthropic", anthropic, (url) => ({ provider: "anthropic", model: "claude-opus-5-6", base_url: url })],
  ["openai-chat", openai, (url) => ({ provider: "openai-chat", model: "gpt-6.2-sol", base_url: `${url}/v1`, capabilities: { tools: true, structured_output: "json_schema", context_window: 200_000, max_output: 8_000 } })],
  ["gemini", gemini, (url) => ({ provider: "gemini", model: "gemini-helium", base_url: `${url}/v1beta` })],
  ["openai-responses", responsesItems, (url) => ({ provider: "openai-responses", model: "gpt-6.2-sol", base_url: `${url}/v1` })],
];
const answers = {
  "without a call": [], "one call": [{ id: "a", json: '{"query": "one"}' }],
  "calls with one ID": [{ id: "a", json: '{"query": "one"}' }, { id: "a", json: '{"query": "two"}' }],
  "a call that is not JSON": [{ id: "a", json: '{"query": "one"}' }, { id: "b", json: '{"query": ' }],
  // The ledger holds the broken calls of an answer behind the others.
  "a call that is not JSON before others": [{ id: "a", json: '{"query": ' }, { id: "b", json: '{"query": "one"}' }, { id: "c", json: "{" }, { id: "d", json: '{"query": "two"}' }],
  "the same without IDs": [{ id: "", json: '{"query": ' }, { id: "", json: '{"query": "one"}' }],
  "the same under one ID": [{ id: "a", json: '{"query": ' }, { id: "a", json: '{"query": "one"}' }],
};

for (const [provider, events, config] of vendors) {
  for (const [name, calls] of Object.entries(answers)) {
    test(`the turn of ${provider} is made again from the recorded answer (${name})`, async () => {
      const vendor = await serve(sse(events(calls)));
      after(() => vendor[Symbol.asyncDispose]());
      const got = await collect(createProvider(config(vendor.url), { env: { ANTHROPIC_API_KEY: "sk-ant-INVENTED" } }).stream(request));
      assert.ok(got.ok, JSON.stringify(got));
      const { native, raw, toolCalls, discarded } = got.response;
      const recorded = [...toolCalls, ...discarded.map(({ id }) => ({ id, arguments: {} }))];
      assert.deepEqual(nativeTurn(provider, raw, recorded), native);
    });
  }
}

test("a provider that needs no turn of its own, and a record that is not one, are sent as plain text", () => {
  assert.equal(nativeTurn("faux", "{}", []), undefined);
  for (const raw of ["", "{}", "[]", '{"content":3}', '{"choices":[]}']) for (const [provider] of vendors) assert.equal(nativeTurn(provider, raw, []), undefined, `${provider} ${raw}`);
});

test("a record with other calls than the ledger holds is sent as plain text", () => {
  const records = {
    anthropic: { content: [{ type: "tool_use", id: "a", name: "find", input: {} }] }, "openai-chat": { choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "a", type: "function", function: { name: "find", arguments: "{}" } }] } }] },
    gemini: { candidates: [{ content: { parts: [{ functionCall: { id: "a", name: "find", args: {} } }] } }] }, "openai-responses": { output: [responses.call("a", { call_id: "a" })] },
  };
  for (const [provider, record] of Object.entries(records)) {
    const turn = (...ids: string[]) => nativeTurn(provider, JSON.stringify(record), ids.map((id) => ({ id, arguments: {} })));
    assert.ok(turn("a"), provider);
    for (const ids of [[], ["b"], ["a", "b"]]) assert.equal(turn(...ids), undefined, `${provider} ${ids.join()}`);
  }
});
