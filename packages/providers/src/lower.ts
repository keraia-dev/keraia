// SPDX-License-Identifier: AGPL-3.0-only

// Turns a request into one the model supports natively, and its answer back (spec 7.6). Structured
// output: the model's own mode, else one forced tool, else JSON in the text. Tools: the model's own,
// else calls written into a structured answer (envelope.ts). An adapter never has to know.

import type { Capabilities } from "@keraia/schema";
import { fromEnvelope, plainHistory, withEnvelope } from "./envelope.ts";
import { Failure, ProviderConfigError } from "./failure.ts";
import { dropNulls, parseJson, requireAll, wireSchema } from "./schema.ts";
import type { RawEvent } from "./stream.ts";
import type { JsonSchema, Message, ModelRequest, ToolSpec } from "./types.ts";

export interface NativeTool extends ToolSpec {
  strict: boolean;
}

export interface NativeRequest {
  system: string;
  messages: readonly Message[];
  tools: readonly NativeTool[];
  toolChoice: "auto" | "none" | { name: string };
  output?: { name: string; schema: JsonSchema };
  maxOutput: number;
  effort?: ModelRequest["effort"];
  temperature?: number;
  cacheKey?: string;
}

interface Converted {
  request: NativeRequest;
  lift: (events: AsyncIterable<RawEvent>) => AsyncIterable<RawEvent>;
}
export interface Lowered extends Converted {
  /** Whether the caller offered tools. */
  mayCall: boolean;
  /** The model cannot have read fewer tokens than this. */
  leastRead: number;
}

export function lower(request: ModelRequest, capabilities: Required<Capabilities>): Lowered {
  try {
    const converted = convert(request, capabilities);
    const leastRead = leastPrompt(converted.request);
    const { context_window } = capabilities;
    if (leastRead > context_window) throw new ProviderConfigError(`the prompt has at least ${leastRead} tokens, more than the context window of ${context_window}; if the model has a larger one, declare context_window under [models] in keraia.toml`);
    return { ...converted, mayCall: (request.tools ?? []).length > 0 && request.toolChoice !== "none", leastRead };
  } catch (error) {
    if (error instanceof ProviderConfigError) throw new Failure("invalid_request", error.message);
    throw error;
  }
}

function convert(request: ModelRequest, capabilities: Required<Capabilities>): Converted {
  const { tools = [], output, toolChoice = "auto", maxOutput = capabilities.max_output, temperature, effort, cacheKey } = request;
  if (output && tools.length > 0) throw new ProviderConfigError("a request has either tools or a schema for the whole answer, not both");
  if (temperature !== undefined && !capabilities.sampling_params) throw new ProviderConfigError("this model takes no sampling parameters");
  const base: NativeRequest = {
    system: request.system, messages: request.messages, tools: [], toolChoice, maxOutput: Math.min(maxOutput, capabilities.max_output),
    ...(temperature !== undefined && { temperature }), ...(effort && { effort }), ...(cacheKey !== undefined && capabilities.prompt_cache && { cacheKey }),
  };
  // Only Anthropic's strict mode knows optional keys; the others want every key present.
  const optionalKeys = capabilities.structured_output === "anthropic_output_config";
  const strict = (wire: JsonSchema) => (optionalKeys ? wire : requireAll(wire));

  if (output) {
    const wire = wireSchema(output.schema);
    if (wire["type"] !== "object") throw new ProviderConfigError("a structured answer must be an object");
    if (capabilities.structured_output !== "none") return { request: { ...base, output: { name: output.name, schema: strict(wire) } }, lift: (events) => jsonAnswer(events, wire) };
    if (capabilities.tools && capabilities.forced_tool_choice) {
      const tool = { name: output.name, description: "Give the answer by calling this tool once.", parameters: capabilities.strict_tools ? strict(wire) : wire, strict: capabilities.strict_tools };
      return { request: { ...base, tools: [tool], toolChoice: { name: output.name } }, lift: (events) => jsonAnswer(callAsText(events, output.name), wire) };
    }
    const system = `${base.system}\n\nAnswer with one JSON object that matches this JSON Schema, and with nothing before or after it:\n${JSON.stringify(wire)}`;
    return { request: { ...base, system }, lift: (events) => jsonAnswer(events, wire) };
  }

  if (capabilities.tools) {
    if (!capabilities.strict_tools) return { request: { ...base, tools: tools.map((tool) => ({ ...tool, parameters: plain(tool.parameters), strict: false })) }, lift: (events) => events };
    const wires = new Map(tools.map((tool) => [tool.name, wireSchema(tool.parameters)]));
    return {
      request: { ...base, tools: tools.map((tool) => ({ ...tool, parameters: strict(wires.get(tool.name)!), strict: true })) },
      lift: (events) => restoreCalls(events, wires),
    };
  }

  const messages = plainHistory(request.messages);
  if (tools.length === 0 || toolChoice === "none") return { request: { ...base, messages }, lift: (events) => events };
  if (capabilities.structured_output === "none") throw new ProviderConfigError("this model can neither call tools nor follow a schema; if it can, declare its capabilities under [models] in keraia.toml");
  const wires = new Map(tools.map((tool) => [tool.name, wireSchema(tool.parameters)]));
  const { system, schema } = withEnvelope(base.system, tools, wires);
  return { request: { ...base, messages, system, output: { name: "turn", schema: strict(schema) } }, lift: (events) => fromEnvelope(events, wires) };
}

/**
 * No more tokens than any tokenizer in common use makes of a text: words, numbers, and signs before a
 * space. In English and LaTeX that is about half of them or more.
 */
export function leastTokens(text: string): number {
  let count = 0;
  for (const [, signs, space] of text.matchAll(/[\p{L}\p{M}]+|[0-9]+|([^\s\p{L}\p{M}\p{N}]+)(\s?)/gu)) if (signs === undefined || space !== "") count += 1;
  return count;
}

/** The model's own turns do not count: servers may leave old reasoning out of them. */
function leastPrompt({ system, messages }: NativeRequest): number {
  const texts = messages.flatMap((message) => (message.role === "user" ? [message.text] : message.role === "tool" ? message.results.map(({ text }) => text) : []));
  return [system, ...texts].reduce((sum, text) => sum + leastTokens(text), 0);
}

/** Drops what TypeBox keeps in symbols. */
const plain = (schema: JsonSchema): JsonSchema => JSON.parse(JSON.stringify(schema)) as JsonSchema;

async function* restoreCalls(events: AsyncIterable<RawEvent>, wires: ReadonlyMap<string, JsonSchema>): AsyncGenerator<RawEvent> {
  for await (const event of events) {
    const wire = event.type === "tool_call" ? wires.get(event.call.name) : undefined;
    yield event.type === "tool_call" && wire ? { ...event, call: { ...event.call, arguments: dropNulls(event.call.arguments, wire) } } : event;
  }
}

export async function* callAsText(events: AsyncIterable<RawEvent>, name: string): AsyncGenerator<RawEvent> {
  for await (const event of events) {
    if (event.type === "text_delta") continue;
    if (event.type === "tool_call") {
      if (event.call.name === name) yield { type: "text_delta", text: JSON.stringify(event.call.arguments) };
    } else if (event.type === "stop" && event.reason === "tool_use") yield { ...event, reason: "end" };
    else yield event;
  }
}

/** Takes off a code fence around the whole answer. One pattern for all of it needs cubic time when a model is stuck in a loop of line feeds. */
function unfenced(text: string): string {
  const trimmed = text.trim();
  const opening = /^```(?:json)?[^\S\n]*\n/.exec(trimmed)?.[0];
  return opening !== undefined && trimmed.length >= opening.length + 3 && trimmed.endsWith("```") ? trimmed.slice(opening.length, -3) : text;
}

/** Holds the text back until it is complete, takes off a code fence, and undoes `requireAll`. What is not JSON passes as it is. */
async function* jsonAnswer(events: AsyncIterable<RawEvent>, wire: JsonSchema): AsyncGenerator<RawEvent> {
  let text = "";
  for await (const event of events) {
    if (event.type === "text_delta") {
      text += event.text;
      continue;
    }
    if (event.type === "stop" && text !== "") {
      const parsed = parseJson(unfenced(text));
      yield { type: "text_delta", text: parsed.ok ? JSON.stringify(dropNulls(parsed.value, wire)) : text };
    }
    yield event;
  }
}
