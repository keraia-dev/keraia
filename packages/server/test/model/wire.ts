// SPDX-License-Identifier: AGPL-3.0-only

// Answers of the vendors in both protocols, as events of a stream, and a server in this process that sends them.

import type { ServerResponse } from "node:http";
import { after } from "node:test";
import type { ModelConfig } from "@keraia/providers";
import { type Answer, type SseEvent, type TestServer, serve, sse } from "../../../providers/test/support/server.ts";

export { type Answer, type SseEvent, json, sse } from "../../../providers/test/support/server.ts";

export interface Said {
  text?: string;
  /** `json` is the text of the arguments, whatever it is worth. With `open` the model was cut off there, so nothing says that the call is whole. */
  calls?: readonly { id?: string; name: string; json: string; open?: boolean }[];
  /** The word of the protocol, `null` for none. */
  stop: string | null;
}
export interface Protocol {
  readonly name: "anthropic" | "openai-chat" | "envelope";
  readonly model: string;
  config(url: string): ModelConfig;
  events(said: Said): SseEvent[];
  /** How this protocol says it. */
  readonly words: { readonly end: string; readonly calls: string; readonly length: string; readonly refusal: string };
}

const MODEL = "claude-opus-5-6";
export const anthropic: Protocol = {
  name: "anthropic", model: MODEL,
  config: (url) => ({ provider: "anthropic", model: MODEL, base_url: url, api_key_env: "ANTHROPIC_API_KEY" }),
  events({ text, calls = [], stop }) {
    const blocks = [
      ...(text === undefined ? [] : [{ block: { type: "text", text: "" }, delta: { type: "text_delta", text }, open: false }]),
      ...calls.map(({ id, name, json, open = false }) => ({ block: { type: "tool_use", ...(id !== undefined && { id }), name, input: {} }, delta: { type: "input_json_delta", partial_json: json }, open })),
    ];
    return [
      { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 400, output_tokens: 1 } } },
      ...blocks.flatMap(({ block, delta, open }, index) => [
        { type: "content_block_start", index, content_block: block }, { type: "content_block_delta", index, delta }, ...(open ? [] : [{ type: "content_block_stop", index }]),
      ]),
      { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 42 } }, { type: "message_stop" },
    ];
  },
  words: { end: "end_turn", calls: "tool_use", length: "max_tokens", refusal: "refusal" },
};

const LOCAL = "qwen3:32b";
const GPT = "gpt-6.2-sol";
const words = { end: "stop", calls: "tool_calls", length: "length", refusal: "content_filter" };
const usage = { prompt_tokens: 400, completion_tokens: 42, total_tokens: 442 };
const chunk = (model: string, delta: object, finish_reason: string | null = null): SseEvent => ({ id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model, choices: [{ index: 0, delta, finish_reason }] });
const over = (model: string, stop: string | null): SseEvent[] => [chunk(model, {}, stop), { id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model, choices: [], usage }, "[DONE]"];

/** With tools of the protocol itself, as local servers offer them. */
export const openai: Protocol = {
  name: "openai-chat", model: LOCAL,
  config: (url) => ({ provider: "openai-chat", model: LOCAL, base_url: `${url}/v1`, capabilities: { tools: true, structured_output: "json_schema", context_window: 32_000, max_output: 4_000 } }),
  events: ({ text, calls = [], stop }) => [
    ...(text === undefined ? [] : [chunk(LOCAL, { role: "assistant", content: text })]),
    ...calls.map(({ id, name, json }, index) => chunk(LOCAL, { tool_calls: [{ index, ...(id !== undefined && { id }), type: "function", function: { name, arguments: json } }] })),
    ...over(LOCAL, stop),
  ],
  words,
};

/** The same protocol with a model that gets its tools as a form for its answer. */
export const enveloped: Protocol = {
  name: "envelope", model: GPT,
  config: (url) => ({ provider: "openai-chat", model: GPT, base_url: `${url}/v1` }),
  events({ text = "", calls = [], stop }) {
    const cut = calls.findIndex(({ open }) => open);
    const parts = (cut === -1 ? calls : calls.slice(0, cut + 1)).map(({ name, json }) => `{"name":${JSON.stringify(name)},"arguments":${json}`);
    return [chunk(GPT, { role: "assistant", content: `{"text":${JSON.stringify(text)},"tool_calls":[${parts.join("},")}${cut === -1 ? `${calls.length > 0 ? "}" : ""}]}` : ""}` }), ...over(GPT, stop)];
  },
  words: { ...words, calls: "stop" },
};
/** Those with a tool call of their own. */
export const PROTOCOLS = [anthropic, openai] as const;

/** Answers in turn, the last one for ever. Closed after the test file. */
export async function vendor(...answers: Answer[]): Promise<TestServer> {
  const server = await serve(...answers);
  after(() => server[Symbol.asyncDispose]());
  return server;
}

/** Sends the events and then breaks the connection, without the end that HTTP asks for. */
export const reset = (events: readonly SseEvent[]): Answer => (response, seen) => {
  sse(events, "hold")(response, seen);
  // What was written has to arrive first.
  response.write("\n", () => { response.destroy(); });
};
/** Sends nothing, not even a header. */
export const mute: Answer = () => {};

/** Whole answer in one event stream. */
export const answer = (protocol: Protocol, said: Said): Answer => sse(protocol.events(said));

/** The response of a request that is still open. */
export function holding(): { answer: Answer; response: Promise<ServerResponse> } {
  const { promise, resolve } = Promise.withResolvers<ServerResponse>();
  return { answer: (response) => resolve(response), response: promise };
}
