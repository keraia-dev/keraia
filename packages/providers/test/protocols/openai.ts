// SPDX-License-Identifier: AGPL-3.0-only

// A server on this machine that speaks the Responses API as OpenAI documents it, and refuses what would store an
// answer, ask for a tool of the server, or give a history back in pieces. No real server has confirmed it. Sources, all of
// 2026-12-23: https://developers.openai.com/api/reference/resources/responses/streaming-events.md, .../guides/reasoning.md,
// .../guides/function-calling.md, and the types of the SDK, which the body has to fit in any case.

import { type Answer, type Seen, type SseEvent, json, serve, sse } from "../support/server.ts";

type Json = Record<string, any>;
const FIELDS = ["model", "input", "instructions", "max_output_tokens", "stream", "store", "tools", "tool_choice", "text", "reasoning", "temperature", "prompt_cache_key"];
const ITEMS = ["message", "reasoning", "function_call", "function_call_output"];

function problem({ path, body }: Seen): string | undefined {
  const problems = Object.keys(body).filter((name) => !FIELDS.includes(name)).map((name) => `Unknown parameter: '${name}'.`);
  const { input = [], tools = [], store, stream } = body as Json;
  if (!path.endsWith("/responses")) problems.push(`no such address: ${path}`);
  if (store !== false) problems.push("this answer would be stored");
  if (stream !== true) problems.push("not a stream");
  for (const { type } of tools as Json[]) if (type !== "function") problems.push(`a tool of the server: ${type}`);
  const open = new Set<string>();
  let thought = false;
  for (const item of input as Json[]) {
    const { type = "message", role, id, call_id, encrypted_content, content } = item;
    if (!ITEMS.includes(type)) problems.push(`Invalid value: '${type}'.`);
    if (type === "reasoning" && encrypted_content == null && !content) problems.push(`Item with id '${id}' not found. Items are not persisted when \`store\` is set to false.`);
    if (type === "function_call") {
      if (id !== undefined && !thought) problems.push(`Item '${id}' of type 'function_call' was provided without its required 'reasoning' item.`);
      open.add(call_id);
    }
    if (type === "function_call_output" && !open.delete(call_id)) problems.push(`No tool call found for function call output with call_id ${call_id}.`);
    // What the model says before its calls stands between them and the reasoning: https://developers.openai.com/api/docs/guides/reasoning.md#phase-parameter
    thought = type === "reasoning" || (thought && role !== "user" && type !== "function_call_output");
  }
  for (const id of open) problems.push(`No tool output found for function call ${id}.`);
  return problems.length > 0 ? problems.join("\n") : undefined;
}

export function openai(...answers: readonly Answer[]) {
  return serve(...answers.map((answer): Answer => (response, seen) => {
    const message = problem(seen);
    (message === undefined ? answer : json(400, { error: { message, type: "invalid_request_error", param: null, code: null } }))(response, seen);
  }));
}

export const usage = { input_tokens: 100, input_tokens_details: { cached_tokens: 60, cache_write_tokens: 10 }, output_tokens: 37, output_tokens_details: { reasoning_tokens: 30 }, total_tokens: 137 };

export const message = (text: string, more: Json = {}): Json => ({ id: "msg_1", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [], logprobs: [] }], ...more });
export const reasoning = (summary: string, more: Json = {}): Json => ({ id: "rs_1", type: "reasoning", summary: summary === "" ? [] : [{ type: "summary_text", text: summary }], encrypted_content: "ENC", ...more });
export const call = (source: string, more: Json = {}): Json => ({ id: `fc_${source}`, type: "function_call", call_id: `c-${source}`, name: "read", arguments: JSON.stringify({ source }), status: "completed", ...more });

export const body = (more: Json = {}): Json => ({ id: "resp_1", object: "response", created_at: 1, status: "in_progress", error: null, incomplete_details: null, instructions: "an echo of the prompt", model: "gpt-6.2-sol", output: [], store: false, usage: null, ...more });

/** The events that OpenAI documents for an answer with these items, their texts sent in pieces of three characters. */
export function answer(items: readonly Json[], end: Json = {}): SseEvent[] {
  const { status = "completed", ...more } = end;
  const pieces = (text: string) => text.match(/[^]{1,3}/gu) ?? [];
  const events = items.flatMap((item, output_index): Json[] => {
    const at = { item_id: item["id"], output_index };
    const inside = item["type"] === "message" ? (item["content"] as Json[]).flatMap((part, content_index): Json[] => [
      { type: "response.content_part.added", ...at, content_index, part: { type: part["type"], text: "" } },
      ...pieces(part["text"] ?? part["refusal"]).map((delta) => ({ type: part["type"] === "refusal" ? "response.refusal.delta" : "response.output_text.delta", ...at, content_index, delta })),
      { type: "response.content_part.done", ...at, content_index, part },
    ])
      : item["type"] === "reasoning" ? [
        ...(item["summary"] as Json[]).flatMap(({ text }, summary_index): Json[] => [{ type: "response.reasoning_summary_part.added", ...at, summary_index, part: { type: "summary_text", text: "" } }, ...pieces(text).map((delta) => ({ type: "response.reasoning_summary_text.delta", ...at, summary_index, delta }))]),
        ...((item["content"] ?? []) as Json[]).flatMap(({ text }, content_index) => pieces(text).map((delta) => ({ type: "response.reasoning_text.delta", ...at, content_index, delta }))),
      ]
        : item["type"] === "function_call" ? [...pieces(item["arguments"]).map((delta) => ({ type: "response.function_call_arguments.delta", ...at, delta })), { type: "response.function_call_arguments.done", ...at, arguments: item["arguments"] }] : [];
    const { content: _content, ...empty } = item;
    return [{ type: "response.output_item.added", output_index, item: { ...empty, status: "in_progress", ...(item["type"] === "message" && { content: [] }) } }, ...inside, { type: "response.output_item.done", output_index, item }];
  });
  const model = more["model"] === undefined ? {} : { model: more["model"] };
  return [
    { type: "response.created", response: body(model) }, { type: "response.in_progress", response: body(model) }, ...events, { type: `response.${status}`, response: body({ status, output: items, usage, ...more }) },
  ].map((event, sequence_number) => ({ ...event, sequence_number }));
}

export const says = (...given: Parameters<typeof answer>): Answer => sse(answer(...given));
