// SPDX-License-Identifier: AGPL-3.0-only

// Chat Completions through the official SDK, for OpenAI and every compatible endpoint: Ollama,
// llama.cpp, vLLM, LM Studio, OpenRouter, Gemini.

import type { Usage } from "@keraia/schema";
import OpenAI from "openai";
import type { ChatCompletionChunk, ChatCompletionCreateParamsStreaming, ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { Failure, ProviderConfigError, redactor, sdkFailure } from "./failure.ts";
import { SDK_TIMEOUT_MS, plainFetch } from "./http.ts";
import type { NativeRequest } from "./lower.ts";
import { parseJson } from "./schema.ts";
import { type RawEvent, type StreamOptions, defineProvider, meaning, toolEvent, withOwnIds } from "./stream.ts";
import type { Effort, Finished, Message, ModelConfig, Provider } from "./types.ts";

/**
 * How one server spells the protocol, as data (src/catalog). It renames and leaves out; it cannot replace a field of a
 * request, switch anything on at the server, or make an answer count that would not count without it (`dialectProblem`).
 */
export interface Dialect {
  /** The name of the output limit. */
  limit?: "max_tokens" | "max_completion_tokens";
  /** The server refuses `stream_options` and reports its usage unasked. */
  usage?: "unasked";
  /** The efforts that the server has, in its own words. Any other is refused before anything is sent. */
  efforts?: Partial<Record<Effort, string>>;
  /** Fields that every request carries; only those in `NARROWING`. */
  constants?: Readonly<Record<string, unknown>>;
  /** What further finish reasons mean. */
  finish?: Readonly<Record<string, Finished>>;
}

/** Every constant field there may be, with its only value. Each one takes a freedom from the server. A new one is a decision about the laws, so it is made here and not in an entry. */
const NARROWING: Readonly<Record<string, unknown>> = { "provider.allow_fallbacks": false, "provider.require_parameters": true };
const MEANINGS: ReadonlySet<unknown> = new Set<Finished>(["end", "tool_use", "length", "refusal"]);

/** What a dialect says that no dialect may say. */
export function dialectProblem({ constants = {}, finish = {} }: Dialect): string | undefined {
  for (const [field, value] of leaves(constants)) if (!Object.hasOwn(NARROWING, field) || NARROWING[field] !== value) return `a request must not carry the constant field ${field}: ${JSON.stringify(value)}`;
  for (const [word, means] of Object.entries(finish)) if (Object.hasOwn(FINISH, word) || !MEANINGS.has(means)) return `the finish reason ${word} must not mean ${String(means)}`;
  return undefined;
}

const leaves = (value: object, path = ""): [string, unknown][] => Object.entries(value).flatMap(([key, inner]) => (
  typeof inner === "object" && inner !== null && !Array.isArray(inner) && Object.keys(inner).length > 0 ? leaves(inner, `${path}${key}.`) : [[`${path}${key}`, inner] as [string, unknown]]));

/** `key` is absent for endpoints that need none. */
export function openaiChat(config: ModelConfig, key: string | undefined, options: StreamOptions = {}, dialect: Dialect = {}): Provider {
  const problem = dialectProblem(dialect);
  if (problem) throw new ProviderConfigError(problem);
  const redact = redactor(key);
  const official = config.base_url === undefined;
  return defineProvider(config, async function* (request, signal, alive) {
    const end = watchForEnd();
    const client = new OpenAI({
      apiKey: key ?? "none", adminAPIKey: null, organization: null, project: null, baseURL: config.base_url ?? "https://api.openai.com/v1",
      fetch: plainFetch(key === undefined ? {} : { authorization: `Bearer ${key}` }, request.maxOutput, (bytes) => { alive(); end.look(bytes); }), maxRetries: 0, timeout: SDK_TIMEOUT_MS, logLevel: "off",
    });
    try {
      yield* readChunks(await client.chat.completions.create(chatBody(config.alias ?? config.model, request, official, dialect), { signal }), end.isThere, dialect);
    } catch (error) {
      throw sdkFailure(error, OpenAI, redact, options.time?.now());
    }
  }, { ...options, secret: key });
}

function chatBody(model: string, request: NativeRequest, official: boolean, { limit = official ? "max_completion_tokens" : "max_tokens", usage, efforts, constants }: Dialect): ChatCompletionCreateParamsStreaming {
  const { system, tools, toolChoice, output, maxOutput, effort, temperature, cacheKey } = request;
  const said = effort && (efforts ? efforts[effort] : effort);
  if (effort && !said) throw new Failure("invalid_request", `this provider has no effort ${effort}, only: ${Object.keys(efforts ?? {}).join(", ") || "none"}`);
  return {
    model, stream: true, ...(usage !== "unasked" && { stream_options: { include_usage: true } }),
    messages: [...(system === "" ? [] : [{ role: "system" as const, content: system }]), ...request.messages.flatMap(toParams)],
    // Compatible servers know the older name, and may refuse parameters they do not know.
    [limit]: maxOutput, ...(official && { store: false }),
    ...(official && cacheKey !== undefined && { prompt_cache_key: cacheKey }),
    ...(tools.length > 0 && {
      tools: tools.map(({ name, description, parameters, strict }) => ({ type: "function" as const, function: { name, description, parameters, ...(strict && { strict }) } })),
      tool_choice: typeof toolChoice === "object" ? { type: "function" as const, function: { name: toolChoice.name } } : toolChoice,
    }),
    ...(output && { response_format: { type: "json_schema" as const, json_schema: { name: output.name, schema: output.schema, strict: true } } }),
    ...(said && { reasoning_effort: said as Effort }), ...(temperature !== undefined && { temperature }), ...constants,
  };
}

function toParams(message: Message): ChatCompletionMessageParam[] {
  if (message.role === "user") return [{ role: "user", content: message.text }];
  if (message.role === "tool") return message.results.map(({ id, text, isError }) => ({ role: "tool", tool_call_id: id, content: isError ? `Error: ${text}` : text }));
  if (message.native?.provider === "openai-chat") return [message.native.content as ChatCompletionMessageParam];
  const { text, toolCalls = [] } = message;
  return [{ role: "assistant", content: text, ...(toolCalls.length > 0 && { tool_calls: toolCalls.map(({ id, name, arguments: args }) => ({ id, type: "function" as const, function: { name, arguments: JSON.stringify(args) } })) }) }];
}

/** The type of the SDK is the list: a new reason breaks the build until somebody has decided what it means. */
const FINISH = {
  stop: "end", length: "length", tool_calls: "tool_use", content_filter: "refusal",
  function_call: undefined, // of a form of calls that no request of ours offers
} satisfies Record<NonNullable<ChatCompletionChunk.Choice["finish_reason"]>, Finished | undefined>;

/** Reasoning is not part of the protocol; compatible servers send it under one of these names. */
type Delta = Omit<ChatCompletionChunk.Choice.Delta, "tool_calls"> & { reasoning_content?: unknown; reasoning?: unknown; reasoning_details?: ReasoningDetail[] | null; tool_calls?: CallPart[] | null };
/** Gemini signs its calls, and refuses a history in which the signature is missing. */
type CallPart = ChatCompletionChunk.Choice.Delta.ToolCall & { extra_content?: unknown };
/** OpenRouter's form for what other vendors sign or encrypt. */
interface ReasoningDetail { type: string; text?: string; summary?: string; signature?: string | null; format?: string | null }

/** The SDK stops at the last line of the protocol, and just the same where the connection has ended before it. */
function watchForEnd() {
  const decoder = new TextDecoder();
  let tail = "\n";
  let there = false;
  return {
    look(bytes: Uint8Array) {
      if (there) return;
      const text = tail + decoder.decode(bytes, { stream: true });
      there = /[\r\n]data: ?\[DONE\]/.test(text);
      tail = text.slice(-16);
    },
    isThere: () => there,
  };
}

async function* readChunks(chunks: AsyncIterable<ChatCompletionChunk>, isWhole: () => boolean, dialect: Dialect): AsyncGenerator<RawEvent> {
  let named: string | undefined;
  let finish: string | null = null;
  let text = "";
  let refusal = "";
  const reasoning: Record<string, string> = {};
  const details: ReasoningDetail[] = [];
  const { calls, add } = collectCalls();
  let last: ChatCompletionChunk | undefined;
  let usage: ChatCompletionChunk["usage"];
  let host: string | undefined;
  for await (const chunk of chunks) {
    last = chunk;
    // OpenRouter names the company that ran the model. It goes into the record of the call and decides nothing.
    const { provider } = chunk as { provider?: unknown };
    if (typeof provider === "string" && provider !== "") host = provider;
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
  if (!last || finish === null || !isWhole()) throw new Failure("transport", "the stream ended before the response was complete");
  const tools = withOwnIds(calls);
  const said = (args: (json: string) => string) => ({
    role: "assistant" as const, content: text, ...reasoning, ...(details.length > 0 && { reasoning_details: details }), ...(refusal !== "" && { refusal }),
    ...(tools.length > 0 && { tool_calls: tools.map(({ id, name, json, extra }) => ({ id, type: "function", function: { name, arguments: args(json) }, ...(extra != null && { extra_content: extra }) })) }),
  });
  const message = said((json) => json);
  const raw = JSON.stringify({ id: last.id, model: last.model, ...(host !== undefined && { provider: host }), choices: [{ index: 0, message, finish_reason: finish }], usage: usage ?? null });
  // Some servers finish a call with `stop`.
  const reason = refusal !== "" ? "refusal" : finish === "stop" && tools.length > 0 ? "tool_use" : meaning({ ...dialect.finish, ...FINISH }, finish);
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

/** The protocol counts cached tokens inside the prompt; `Usage` keeps them apart. Gemini counts its reasoning only in the total. */
function toUsage(usage: NonNullable<ChatCompletionChunk["usage"]>): Usage {
  const details = usage.prompt_tokens_details as { cached_tokens?: number | null; cache_write_tokens?: number | null } | null | undefined;
  const cacheRead = details?.cached_tokens ?? 0;
  const cacheWrite = details?.cache_write_tokens ?? 0;
  const besidesPrompt = usage.total_tokens - usage.prompt_tokens;
  return { input: Math.max(0, usage.prompt_tokens - cacheRead - cacheWrite), output: besidesPrompt > usage.completion_tokens ? besidesPrompt : usage.completion_tokens, cacheRead, cacheWrite };
}
