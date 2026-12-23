// SPDX-License-Identifier: AGPL-3.0-only

// The Responses API through the official SDK, for OpenAI and for servers that speak it too: xAI, Mistral, Azure, Amazon
// Bedrock, OpenRouter. Newer GPT models call tools only here, and some models exist only here.

import type { Usage } from "@keraia/schema";
import OpenAI from "openai";
import type { Response, ResponseCreateParamsStreaming, ResponseError, ResponseInputItem, ResponseOutputItem, ResponseReasoningItem, ResponseStreamEvent, ResponseUsage } from "openai/resources/responses/responses";
import { Failure, type Redact, redactor, sdkFailure } from "../failure.ts";
import { SDK_TIMEOUT_MS, plainFetch } from "../http.ts";
import type { NativeRequest } from "../lower.ts";
import { capabilitiesOf } from "../models.ts";
import { parseJson } from "../schema.ts";
import { type RawEvent, type StreamOptions, defineProvider, meaning, toolEvent, withOwnIds } from "../stream.ts";
import type { Finished, Message, ModelConfig, Provider } from "../types.ts";

/** The server says at once that it has begun. Then the model thinks, and that it shows signs of life meanwhile is documented only for answers in the background. */
const PATIENCE = { gapMs: 600_000 };

/** `key` is absent for endpoints that need none. */
export function openaiResponses(config: ModelConfig, key: string | undefined, options: StreamOptions = {}): Provider {
  const redact = redactor(key);
  const { adaptive_thinking } = capabilitiesOf(config);
  return defineProvider(config, async function* (request, signal, alive) {
    // Everything the SDK would otherwise look up in the environment is fixed here.
    const client = new OpenAI({
      apiKey: key ?? "none", adminAPIKey: null, organization: null, project: null, webhookSecret: null, baseURL: config.base_url ?? "https://api.openai.com/v1",
      fetch: plainFetch(key === undefined ? {} : { authorization: `Bearer ${key}` }, request.maxOutput, alive), maxRetries: 0, timeout: SDK_TIMEOUT_MS, logLevel: "off",
    });
    try {
      yield* readResponse(await client.responses.create(responseBody(config, request, adaptive_thinking), { signal }), request.output !== undefined, redact);
    } catch (error) {
      throw codedFailure(error, redact) ?? sdkFailure(error, OpenAI, redact, options.time?.now());
    }
  }, { ...options, patience: { ...PATIENCE, ...options.patience }, secret: key });
}

function responseBody({ model, alias = model, base_url }: ModelConfig, { system, messages, tools, toolChoice, output, maxOutput, effort, temperature, cacheKey }: NativeRequest, summaries: boolean): ResponseCreateParamsStreaming {
  return {
    // Not only for OpenAI: every server that keeps answers does so unless it is told not to.
    model: alias, stream: true, store: false, input: messages.flatMap(toItems), max_output_tokens: maxOutput, ...(system !== "" && { instructions: system }),
    ...(tools.length > 0 && {
      tools: tools.map(({ name, description, parameters, strict }) => ({ type: "function" as const, name, description, parameters, strict })),
      tool_choice: typeof toolChoice === "object" ? { type: "function" as const, name: toolChoice.name } : toolChoice,
    }),
    ...(output && { text: { format: { type: "json_schema" as const, name: output.name, schema: output.schema, strict: true } } }),
    // OpenAI gives summaries only to organisations that it has verified, and refuses the request of any other.
    ...((effort || summaries) && { reasoning: { ...(effort && { effort }), ...(summaries && { summary: "auto" as const }) } }),
    ...(temperature !== undefined && { temperature }), ...(isOpenAI(base_url) && cacheKey !== undefined && { prompt_cache_key: cacheKey }),
  };
}

/** Others may refuse a parameter that is only a hint. */
const isOpenAI = (address: string | undefined): boolean => address === undefined || URL.parse(address)?.hostname === "api.openai.com";

function toItems(message: Message): ResponseInputItem[] {
  if (message.role === "user") return [{ role: "user", content: message.text }];
  if (message.role === "tool") return message.results.map(({ id, text, isError }) => ({ type: "function_call_output", call_id: id, output: isError ? `Error: ${text}` : text }));
  if (message.native?.provider === "openai-responses") return message.native.content as ResponseInputItem[];
  const { text, toolCalls = [] } = message;
  return [...(text === "" ? [] : [{ role: "assistant" as const, content: text }]), ...toolCalls.map(({ id, name, arguments: args }) => ({ type: "function_call" as const, call_id: id, name, arguments: JSON.stringify(args) }))];
}

/** The type of the SDK is the list: a new reason breaks the build until somebody has decided what it means. */
const INCOMPLETE = {
  max_output_tokens: "length", content_filter: "refusal",
  max_messages: undefined, steered: undefined, reasoning_deadline_exceeded: undefined, // of settings that no request of ours has
} satisfies Record<NonNullable<Response.IncompleteDetails["reason"]>, Finished | undefined>;

const confused = (what: string, raw?: string) => new Failure("malformed_output", `the stream contradicts itself: ${what}`, { ...(raw !== undefined && { raw }) });

/** `structured`: the whole answer is one object, so remarks that the model makes on the way to it are no part of it. */
async function* readResponse(events: AsyncIterable<ResponseStreamEvent>, structured: boolean, redact: Redact): AsyncGenerator<RawEvent> {
  let named: string | undefined;
  let id: string | undefined;
  let written = "";
  const remarks = new Set<number>();
  const closed: ResponseOutputItem[] = [];
  let ended: { status: "completed" | "incomplete"; response: Response } | undefined;
  for await (const event of events) {
    if ("response" in event && isResponse(event.response)) {
      if (id !== undefined && event.response.id !== id) throw confused("a second answer");
      id = event.response.id;
      // Every new name is passed on: with two of them the model counts as unknown (stream.ts).
      if (event.response.model && event.response.model !== named) {
        named = event.response.model;
        yield { type: "response_meta", model: named, responseId: id };
      }
    }
    switch (event.type) {
      case "response.output_item.added":
        if (structured && event.item.type === "message" && event.item.phase === "commentary") remarks.add(event.output_index);
        break;
      case "response.output_text.delta":
        written += event.delta;
        yield { type: remarks.has(event.output_index) ? "reasoning_delta" : "text_delta", text: event.delta };
        break;
      case "response.reasoning_summary_part.added":
        if (event.summary_index > 0) yield { type: "reasoning_delta", text: "\n\n" };
        break;
      case "response.reasoning_summary_text.delta":
      case "response.reasoning_text.delta": yield { type: "reasoning_delta", text: event.delta }; break;
      case "response.output_item.done": closed[event.output_index] = event.item; break;
      case "response.failed": throw responseFailure(event.response.error, redact);
      case "response.completed": ended = { status: "completed", response: event.response }; break;
      case "response.incomplete": ended = { status: "incomplete", response: event.response }; break;
      default:
    }
    if (ended) break; // whether or not the connection is closed
  }
  if (!ended) throw new Failure("transport", "the stream ended before the response was complete");
  const { status, response } = ended;
  // Some servers leave the items out of the last event.
  const output = response.output?.length > 0 ? [...response.output] : closed.filter((item) => item !== undefined);
  const said = output.flatMap((item) => (item.type === "message" ? item.content : []));
  const text = said.map((part) => (part.type === "output_text" ? part.text : "")).join("");
  // An item that was open when the answer reached its limit may never have been closed.
  const isOpen = status === "incomplete" && written !== text && written.startsWith(text);
  if (isOpen) output.push({ type: "message", role: "assistant", status, content: [{ type: "output_text", text: written.slice(text.length), annotations: [] }] } as unknown as ResponseOutputItem);
  // Not the rest: a server repeats the whole request there.
  const raw = JSON.stringify({ id: response.id, model: response.model, status: response.status, incomplete_details: response.incomplete_details, output, usage: response.usage });
  if (response.usage) yield { type: "usage", usage: toUsage(response.usage) };
  if (response.status !== undefined && response.status !== status) throw confused(`it is ${status} and ${response.status}`, raw);

  const foreign = output.find(({ type }) => type !== "message" && type !== "reasoning" && type !== "function_call");
  if (foreign) throw new Failure("malformed_output", `the server used or added something that nobody asked for: ${foreign.type}`, { raw });
  if (said.some(({ type }) => type !== "output_text" && type !== "refusal")) throw new Failure("malformed_output", "the server sends text in a form this package does not know", { raw });
  if (text !== written && !isOpen) throw confused("its pieces are not the text that it ends with", raw);

  const calls = callsOf(output);
  const reason = status === "incomplete" ? meaning(INCOMPLETE, response.incomplete_details?.reason ?? "") : said.some(({ type }) => type === "refusal") ? "refusal" : calls.length > 0 ? "tool_use" : "end";
  if (!reason) throw new Failure("malformed_output", `no usable answer, incomplete for the reason ${JSON.stringify(response.incomplete_details?.reason)}`, { raw });
  if (calls.some(({ name }) => !name)) throw new Failure("malformed_output", "a tool call has no name", { raw });
  for (const call of calls) yield toolEvent(call, reason);
  yield { type: "stop", reason, raw, native: { provider: "openai-responses", content: itemsAgain(output).content } };
}

const isResponse = (value: unknown): value is Response => typeof value === "object" && value !== null && "id" in value;

/** Reasoning that the server has neither stored nor handed over is only a name for something that is gone. */
const isGone = (item: ResponseOutputItem): boolean => item.type === "reasoning" && !item.encrypted_content && !(item as ResponseReasoningItem).content?.length;

const callsOf = (output: readonly ResponseOutputItem[]) => withOwnIds(output.flatMap((item) => (item.type === "function_call" ? [{ id: item.call_id, name: item.name, json: (item.status ?? "completed") === "completed" ? item.arguments : undefined }] : [])));

/** The items of an answer as the next request gives them back, with the IDs that its calls have here. */
export function itemsAgain(output: readonly ResponseOutputItem[]): { content: unknown[]; ids: string[] } {
  const ids = callsOf(output).map((call) => call.id);
  let next = 0;
  // An item under its own ID is refused without the reasoning before it.
  const nameless = output.some(isGone);
  const content = output.filter((item) => !isGone(item)).map((item) => {
    const { id, ...rest } = item as ResponseOutputItem & { id?: string };
    const again = nameless || id === undefined ? rest : { id, ...rest };
    return item.type === "function_call" ? { ...again, call_id: ids[next++]!, arguments: parseJson(item.arguments).ok ? item.arguments : "{}" } : again;
  });
  return { content, ids };
}

/** The protocol counts cached tokens inside the prompt; `Usage` keeps them apart. What is missing stays missing (stream.ts). */
function toUsage({ input_tokens, output_tokens, input_tokens_details: details }: Partial<ResponseUsage>): Usage {
  const cacheRead = details?.cached_tokens ?? 0;
  const cacheWrite = details?.cache_write_tokens ?? 0;
  return { input: Math.max(0, (input_tokens ?? Number.NaN) - cacheRead - cacheWrite), output: output_tokens ?? Number.NaN, cacheRead, cacheWrite };
}

/** The codes that an answer can fail with and that are neither an outage nor known to `sdkFailure`. */
const CODES: readonly [codes: RegExp, kind: "rate_limited" | "content_policy" | "invalid_request"][] = [
  [/^rate_limit_exceeded$/, "rate_limited"], [/^(bio_policy|image_content_policy_violation)$/, "content_policy"], [/^(invalid_\w+|data_residency_mismatch|context_length_exceeded)$/, "invalid_request"],
];

/** An error in the middle of an answer has no status, only a code. */
function codedFailure(error: unknown, redact: Redact): Failure | undefined {
  if (!(error instanceof OpenAI.APIError) || error.status !== undefined) return undefined;
  const { code, message } = (error.error ?? {}) as { code?: unknown; message?: unknown };
  const kind = CODES.find(([codes]) => codes.test(String(code)))?.[1];
  return kind && new Failure(kind, redact(`error in the stream ${String(code)}: ${String(message)}`));
}

/** The same error, whether it comes as an event of its own or as the end of an answer. */
function responseFailure(error: ResponseError | null, redact: Redact): Failure {
  const thrown = new OpenAI.APIError(undefined, error ?? {}, "the answer failed", undefined);
  return codedFailure(thrown, redact) ?? sdkFailure(thrown, OpenAI, redact);
}
