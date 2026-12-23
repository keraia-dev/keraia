// SPDX-License-Identifier: AGPL-3.0-only

// Chat Completions through the official SDK, for OpenAI and every compatible endpoint: Ollama,
// llama.cpp, vLLM, LM Studio, OpenRouter, Gemini.

import type { Usage } from "@keraia/schema";
import OpenAI from "openai";
import type { ChatCompletionChunk, ChatCompletionCreateParamsStreaming, ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { Failure, redactor, sdkFailure } from "./failure.ts";
import { SDK_TIMEOUT_MS, plainFetch } from "./http.ts";
import type { NativeRequest } from "./lower.ts";
import { parseJson } from "./schema.ts";
import { type RawEvent, type StreamOptions, defineProvider, toolEvent } from "./stream.ts";
import type { Finished, Message, ModelConfig, Provider } from "./types.ts";

/** `key` is absent for endpoints that need none. */
export function openaiChat(config: ModelConfig, key: string | undefined, options: StreamOptions = {}): Provider {
  const redact = redactor(key);
  const official = config.base_url === undefined;
  return defineProvider(config, async function* (request, signal, alive) {
    const client = new OpenAI({
      apiKey: key ?? "none", adminAPIKey: null, organization: null, project: null, baseURL: config.base_url ?? "https://api.openai.com/v1",
      fetch: plainFetch(key === undefined ? {} : { authorization: `Bearer ${key}` }, request.maxOutput, alive), maxRetries: 0, timeout: SDK_TIMEOUT_MS, logLevel: "off",
    });
    try {
      yield* readChunks(await client.chat.completions.create(chatBody(config.model, request, official), { signal }));
    } catch (error) {
      throw sdkFailure(error, OpenAI, redact);
    }
  }, { ...options, secret: key });
}

function chatBody(model: string, request: NativeRequest, official: boolean): ChatCompletionCreateParamsStreaming {
  const { system, tools, toolChoice, output, maxOutput, effort, temperature, cacheKey } = request;
  return {
    model, stream: true, stream_options: { include_usage: true },
    messages: [...(system === "" ? [] : [{ role: "system" as const, content: system }]), ...request.messages.flatMap(toParams)],
    // Compatible servers know the older name, and may refuse parameters they do not know.
    ...(official ? { max_completion_tokens: maxOutput, store: false } : { max_tokens: maxOutput }),
    ...(official && cacheKey !== undefined && { prompt_cache_key: cacheKey }),
    ...(tools.length > 0 && {
      tools: tools.map(({ name, description, parameters, strict }) => ({ type: "function" as const, function: { name, description, parameters, ...(strict && { strict }) } })),
      tool_choice: typeof toolChoice === "object" ? { type: "function" as const, function: { name: toolChoice.name } } : toolChoice,
    }),
    ...(output && { response_format: { type: "json_schema" as const, json_schema: { name: output.name, schema: output.schema, strict: true } } }),
    ...(effort && { reasoning_effort: effort }), ...(temperature !== undefined && { temperature }),
  };
}

function toParams(message: Message): ChatCompletionMessageParam[] {
  if (message.role === "user") return [{ role: "user", content: message.text }];
  if (message.role === "tool") return message.results.map(({ id, text, isError }) => ({ role: "tool", tool_call_id: id, content: isError ? `Error: ${text}` : text }));
  if (message.native?.provider === "openai-chat") return [message.native.content as ChatCompletionMessageParam];
  const { text, toolCalls = [] } = message;
  return [{ role: "assistant", content: text, ...(toolCalls.length > 0 && { tool_calls: toolCalls.map(({ id, name, arguments: args }) => ({ id, type: "function" as const, function: { name, arguments: JSON.stringify(args) } })) }) }];
}

const FINISH: Partial<Record<string, Finished>> = { stop: "end", length: "length", tool_calls: "tool_use", content_filter: "refusal" };

/** Reasoning is not part of the protocol; compatible servers send it under one of these names. */
type Delta = Omit<ChatCompletionChunk.Choice.Delta, "tool_calls"> & { reasoning_content?: unknown; reasoning?: unknown; reasoning_details?: ReasoningDetail[] | null; tool_calls?: CallPart[] | null };
/** Gemini signs its calls, and refuses a history in which the signature is missing. */
type CallPart = ChatCompletionChunk.Choice.Delta.ToolCall & { extra_content?: unknown };
/** OpenRouter's form for what other vendors sign or encrypt. */
interface ReasoningDetail { type: string; text?: string; summary?: string; signature?: string | null; format?: string | null }

async function* readChunks(chunks: AsyncIterable<ChatCompletionChunk>): AsyncGenerator<RawEvent> {
  let named: string | undefined;
  let finish: string | null = null;
  let text = "";
  let refusal = "";
  const reasoning: Record<string, string> = {};
  const details: ReasoningDetail[] = [];
  const { calls, add } = collectCalls();
  let last: ChatCompletionChunk | undefined;
  let usage: ChatCompletionChunk["usage"];
  for await (const chunk of chunks) {
    last = chunk;
    // Every new name is passed on: with two of them the model counts as unknown (stream.ts).
    if (chunk.model && chunk.model !== named) {
      named = chunk.model;
      yield { type: "response_meta", model: chunk.model, responseId: chunk.id };
    }
    if (chunk.usage) {
      usage = chunk.usage;
      yield { type: "usage", usage: toUsage(chunk.usage) };
    }
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    const delta = (choice.delta ?? {}) as Delta;
    for (const field of ["reasoning_content", "reasoning"] as const) {
      const part = delta[field];
      if (typeof part !== "string" || part === "") continue;
      // Some servers send the same text under both names.
      if (field === "reasoning_content" || typeof delta.reasoning_content !== "string") yield { type: "reasoning_delta", text: part };
      reasoning[field] = (reasoning[field] ?? "") + part;
    }
    for (const part of delta.reasoning_details ?? []) addDetail(details, part);
    if (typeof (delta.content ?? "") !== "string" || typeof (delta.refusal ?? "") !== "string") throw new Failure("malformed_output", "the server sends text in a form this package does not know");
    if (delta.content) {
      text += delta.content;
      yield { type: "text_delta", text: delta.content };
    }
    refusal += delta.refusal ?? "";
    delta.tool_calls?.forEach(add);
    if (choice.finish_reason) finish = choice.finish_reason;
  }
  if (!last || finish === null) throw new Failure("transport", "the stream ended before the response was complete");
  const tools = withOwnIds(calls);
  const said = (args: (json: string) => string) => ({
    role: "assistant" as const, content: text, ...reasoning, ...(details.length > 0 && { reasoning_details: details }), ...(refusal !== "" && { refusal }),
    ...(tools.length > 0 && { tool_calls: tools.map(({ id, name, json, extra }) => ({ id, type: "function", function: { name, arguments: args(json) }, ...(extra != null && { extra_content: extra }) })) }),
  });
  const message = said((json) => json);
  const raw = JSON.stringify({ id: last.id, model: last.model, choices: [{ index: 0, message, finish_reason: finish }], usage: usage ?? null });
  // Some servers finish a call with `stop`.
  const reason = refusal !== "" ? "refusal" : finish === "stop" && tools.length > 0 ? "tool_use" : FINISH[finish];
  if (!reason) throw new Failure("malformed_output", `unknown finish reason ${JSON.stringify(finish)}`, { raw });
  if (tools.some(({ name }) => name === "")) throw new Failure("malformed_output", "a tool call has no name", { raw });
  for (const call of tools) yield toolEvent(call, reason);
  // Servers that parse the history refuse all of it when the arguments of one call are not JSON.
  yield { type: "stop", reason, raw, native: { provider: "openai-chat", content: said((json) => (parseJson(json).ok ? json : "{}")) } };
}

/** The parts of a text or a summary follow each other, and a signature ends a text. Everything else comes whole. */
function addDetail(details: ReasoningDetail[], part: ReasoningDetail): void {
  const last = details.at(-1);
  const field = part.type === "reasoning.text" ? "text" : part.type === "reasoning.summary" ? "summary" : undefined;
  if (!field || last?.type !== part.type || last.signature) return void details.push({ ...part });
  last[field] = (last[field] ?? "") + (part[field] ?? "");
  for (const key of ["signature", "format"] as const) if (part[key]) last[key] ??= part[key];
}

interface Call { id: string; name: string; json: string; extra?: unknown }

/**
 * Puts calls together from their parts. The protocol numbers calls and names each one once, but
 * servers differ: some give every call the same number, some give none, some repeat name and ID.
 */
function collectCalls(): { calls: Call[]; add: (part: CallPart) => void } {
  const calls: Call[] = [];
  const numbered = new Map<number, Call>();
  let last: Call | undefined;
  return {
    calls,
    add({ index, id, function: said, extra_content }) {
      const { name, arguments: json } = said ?? {};
      const text: unknown = json ?? "";
      let call = index == null ? ((id && calls.find((known) => known.id === id)) || last) : numbered.get(index);
      // Another name begins another call, unless the one so far still waits for it.
      if (!call || (name && (id && call.id ? id !== call.id : parseJson(call.json).ok))) calls.push(call = { id: "", name: "", json: "" });
      call.id ||= id ?? "";
      call.name ||= name ?? "";
      call.extra ??= extra_content;
      call.json += typeof text === "string" ? text : JSON.stringify(text); // some send the object itself
      if (index != null) numbered.set(index, call);
      last = call;
    },
  };
}

/** Every call needs an ID that no other call of the response has: its result is matched by it. */
function withOwnIds(calls: readonly Call[]): Call[] {
  const taken = new Set<string>();
  return calls.map((call, index) => {
    let id = call.id || `call-${index}`;
    while (taken.has(id)) id += `-${index}`;
    taken.add(id);
    return { ...call, id };
  });
}

/** The protocol counts cached tokens inside the prompt; `Usage` keeps them apart. Gemini counts its reasoning only in the total. */
function toUsage(usage: NonNullable<ChatCompletionChunk["usage"]>): Usage {
  const details = usage.prompt_tokens_details as { cached_tokens?: number | null; cache_write_tokens?: number | null } | null | undefined;
  const cacheRead = details?.cached_tokens ?? 0;
  const cacheWrite = details?.cache_write_tokens ?? 0;
  const besidesPrompt = usage.total_tokens - usage.prompt_tokens;
  return { input: Math.max(0, usage.prompt_tokens - cacheRead - cacheWrite), output: besidesPrompt > usage.completion_tokens ? besidesPrompt : usage.completion_tokens, cacheRead, cacheWrite };
}
