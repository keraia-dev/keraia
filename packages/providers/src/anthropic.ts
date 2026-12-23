// SPDX-License-Identifier: AGPL-3.0-only

// Messages API through the official SDK.

import Anthropic from "@anthropic-ai/sdk";
import type { Usage } from "@keraia/schema";
import { Failure, redactor, sdkFailure } from "./failure.ts";
import { SDK_TIMEOUT_MS, plainFetch } from "./http.ts";
import type { NativeRequest } from "./lower.ts";
import { capabilitiesOf } from "./models.ts";
import { type RawEvent, type StreamOptions, defineProvider, meaning, toolEvent, withOwnIds } from "./stream.ts";
import type { Finished, Message, ModelConfig, Provider } from "./types.ts";

/** `key` is absent for endpoints that need none. */
export function anthropic(config: ModelConfig, key: string | undefined, options: StreamOptions = {}): Provider {
  const redact = redactor(key);
  const { adaptive_thinking } = capabilitiesOf(config);
  return defineProvider(config, async function* (request, signal, alive) {
    // Everything the SDK would otherwise look up in the environment or in a login on disk is fixed here.
    const client = new Anthropic({
      apiKey: key ?? "none", authToken: null, baseURL: config.base_url ?? "https://api.anthropic.com", fetch: plainFetch(key === undefined ? {} : { "x-api-key": key }, request.maxOutput, alive),
      maxRetries: 0, timeout: SDK_TIMEOUT_MS, streamIdleTimeout: null, logLevel: "off", openTelemetry: false,
    });
    try {
      yield* readMessage(await client.messages.create({ ...messagesBody(config.alias ?? config.model, request, adaptive_thinking), stream: true }, { signal }));
    } catch (error) {
      throw sdkFailure(error, Anthropic, redact, options.time?.now());
    }
  }, { ...options, secret: key });
}

const CACHE = { cache_control: { type: "ephemeral" } } as const;

function messagesBody(model: string, request: NativeRequest, adaptiveThinking: boolean): Omit<Anthropic.MessageCreateParamsStreaming, "stream"> {
  const { system, tools, toolChoice, output, effort, temperature } = request;
  // Three of the four allowed cache points: the tools, the system prompt and the end of the conversation.
  const cache = request.cacheKey === undefined ? {} : CACHE;
  const messages = request.messages.map(toParam);
  const last = messages.at(-1)?.content;
  if (Array.isArray(last) && last.length > 0) last[last.length - 1] = { ...last.at(-1)!, ...cache } as Anthropic.ContentBlockParam;
  const forced = typeof toolChoice === "object";
  return {
    model, max_tokens: request.maxOutput, messages,
    ...(system !== "" && { system: [{ type: "text", text: system, ...cache }] }),
    // Not `eager_input_streaming`: it gives up validation for earlier fragments, and calls are only used whole.
    ...(tools.length > 0 && {
      tools: tools.map(({ name, description, parameters, strict }, index) => ({ name, description, input_schema: parameters as Anthropic.Tool.InputSchema, ...(strict && { strict }), ...(index === tools.length - 1 && cache) })),
      tool_choice: forced ? { type: "tool", name: toolChoice.name } : { type: toolChoice },
    }),
    // A forced call and thinking exclude each other. The reasoning is only shown as a summary, and only on request.
    ...(adaptiveThinking && !forced && { thinking: { type: "adaptive", display: "summarized" } }),
    ...((effort || output) && { output_config: { ...(effort && { effort }), ...(output && { format: { type: "json_schema", schema: output.schema } }) } }),
    ...(temperature !== undefined && { temperature }),
  } as Omit<Anthropic.MessageCreateParamsStreaming, "stream">;
}

function toParam(message: Message): Anthropic.MessageParam {
  if (message.role === "user") return { role: "user", content: [{ type: "text", text: message.text }] };
  if (message.role === "tool") {
    return { role: "user", content: message.results.map(({ id, text, isError }) => ({ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }], ...(isError && { is_error: true }) })) };
  }
  // Reasoning blocks are signed and tied to the conversation: they go back unchanged or not at all.
  if (message.native?.provider === "anthropic") return { role: "assistant", content: message.native.content as Anthropic.ContentBlockParam[] };
  return { role: "assistant", content: [
    ...(message.text === "" ? [] : [{ type: "text" as const, text: message.text }]),
    ...(message.toolCalls ?? []).map(({ id, name, arguments: input }) => ({ type: "tool_use" as const, id, name, input })),
  ] };
}

/** The type of the SDK is the list: a new reason breaks the build until somebody has decided what it means. */
const STOP = {
  end_turn: "end", stop_sequence: "end", tool_use: "tool_use", max_tokens: "length", model_context_window_exceeded: "length", refusal: "refusal",
  pause_turn: undefined, // only for tools that run at the vendor, and no request of ours has any
} satisfies Record<Anthropic.StopReason, Finished | undefined>;

/** Reads the raw events instead of the SDK's message helper, whose lenient parser would turn a cut-off call into a plausible one. */
export async function* readMessage(events: AsyncIterable<Anthropic.RawMessageStreamEvent>): AsyncGenerator<RawEvent> {
  let message: Anthropic.Message | undefined;
  let stop: string | null = null;
  let complete = false;
  const blocks: Anthropic.ContentBlock[] = [];
  const inputs = new Map<number, string>();
  const closed = new Set<number>();
  const confused = (what: string) => new Failure("malformed_output", `the stream contradicts itself: ${what}`);
  for await (const event of events) {
    switch (event.type) {
      case "message_start":
        if (message) throw confused("a second answer");
        message = event.message;
        yield { type: "response_meta", model: message.model, responseId: message.id };
        yield { type: "usage", usage: toUsage(message.usage) };
        break;
      case "content_block_start":
        if (event.index !== blocks.length) throw confused("its blocks are not in order");
        blocks.push({ ...event.content_block });
        if (event.content_block.type === "tool_use") inputs.set(event.index, "");
        break;
      case "content_block_delta": {
        const block = blocks[event.index];
        const { delta } = event;
        if (!block || (delta.type === "text_delta" && block.type !== "text")) throw confused("text that belongs to no block");
        if (delta.type === "text_delta" && block.type === "text") {
          block.text += delta.text;
          yield { type: "text_delta", text: delta.text };
        } else if (delta.type === "thinking_delta" && block.type === "thinking") {
          block.thinking += delta.thinking;
          if (delta.thinking !== "") yield { type: "reasoning_delta", text: delta.thinking };
        } else if (delta.type === "signature_delta" && block.type === "thinking") block.signature = delta.signature;
        else if (delta.type === "input_json_delta") inputs.set(event.index, (inputs.get(event.index) ?? "") + delta.partial_json);
        break;
      }
      case "content_block_stop": closed.add(event.index); break;
      case "message_delta":
        stop = event.delta.stop_reason;
        if (message) {
          message = { ...message, usage: { ...message.usage, ...withoutNulls(event.usage ?? {}) }, stop_reason: event.delta.stop_reason, stop_details: event.delta.stop_details ?? null };
          yield { type: "usage", usage: toUsage(message.usage) };
        }
        break;
      case "message_stop": complete = true; break;
      default:
    }
    if (complete) break; // whether or not the connection is closed
  }
  if (!message || !complete || stop === null) throw new Failure("transport", "the stream ended before the response was complete");
  const raw = JSON.stringify({ ...message, content: blocks.map((block, index) => (inputs.has(index) ? { ...block, input_json: inputs.get(index) } : block)) });
  const reason = meaning(STOP, stop);
  if (!reason) throw new Failure("malformed_output", stop === "schema_enforcement_failed" ? "the model could not follow the schema" : `unknown stop reason ${JSON.stringify(stop)}`, { raw });
  const ids = withOwnIds(blocks.flatMap((block, index) => (block.type === "tool_use" ? [{ index, id: block.id }] : [])));
  const content: unknown[] = [];
  const calls: RawEvent[] = [];
  for (const [index, block] of blocks.entries()) {
    if (block.type !== "tool_use") {
      if (block.type !== "text" || block.text !== "") content.push(block);
      continue;
    }
    if (!block.name) throw new Failure("malformed_output", "a tool call has no name", { raw });
    // A call without arguments has an empty text here, and only the end of its block tells it from one that was cut off.
    const json = closed.has(index) ? inputs.get(index) || "{}" : undefined;
    const { id } = ids.find((own) => own.index === index)!;
    const call = toolEvent({ id, name: block.name, json }, reason);
    content.push({ ...block, id, input: call.type === "tool_call" ? call.call.arguments : {} });
    calls.push(call);
  }
  yield* calls;
  yield { type: "stop", reason, raw, native: { provider: "anthropic", content } };
}

const withoutNulls = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, inner]) => inner !== null)) as { [K in keyof T]?: NonNullable<T[K]> };

/** What is missing stays missing, so that the report does not count (stream.ts). Only the cache may have nothing to say. */
function toUsage(usage: Partial<Anthropic.Usage> | undefined): Usage {
  return { input: usage?.input_tokens ?? Number.NaN, output: usage?.output_tokens ?? Number.NaN, cacheRead: usage?.cache_read_input_tokens ?? 0, cacheWrite: usage?.cache_creation_input_tokens ?? 0 };
}
