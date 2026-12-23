// SPDX-License-Identifier: AGPL-3.0-only

// Tool calls for models and clients that only offer structured output: the whole turn is one JSON
// object, `{ "text": …, "tool_calls": […] }`. History is JSON too, so no text from a source or a
// tool can pass itself off as another turn.

import { Failure } from "./failure.ts";
import { dropNulls, parseJson } from "./schema.ts";
import type { RawEvent } from "./stream.ts";
import type { JsonSchema, Message, ToolSpec } from "./types.ts";

const closed = (properties: Record<string, JsonSchema>): JsonSchema => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });

export function withEnvelope(system: string, tools: readonly ToolSpec[], wires: ReadonlyMap<string, JsonSchema>): { system: string; schema: JsonSchema } {
  const calls = tools.map(({ name }) => closed({ name: { type: "string", enum: [name] }, arguments: wires.get(name)! }));
  return {
    system: `${system}

<tools>
You cannot run anything yourself. To use a tool, put a call into "tool_calls"; the results come with the next message.
${tools.map(({ name, description }) => JSON.stringify({ name, description })).join("\n")}
</tools>
<answer_format>
Your whole answer is one JSON object: "text" is what you say to the user, "tool_calls" lists the calls you make now, or is empty when you are done.
</answer_format>`,
    schema: closed({ text: { type: "string" }, tool_calls: { type: "array", items: calls.length === 1 ? calls[0]! : { anyOf: calls } } }),
  };
}

/** The conversation without tool messages, in the form `withEnvelope` asks the model to use. */
export function plainHistory(messages: readonly Message[]): Message[] {
  return messages.map((message): Message => {
    if (message.role === "user") return message;
    if (message.role === "tool") return { role: "user", text: JSON.stringify({ tool_results: message.results.map(({ id, text, isError }) => ({ id, text, ...(isError && { error: true }) })) }) };
    const { text, toolCalls = [] } = message;
    return { role: "assistant", text: toolCalls.length === 0 ? text : JSON.stringify({ text, tool_calls: toolCalls.map(({ id, name, arguments: args }) => ({ id, name, arguments: args })) }) };
  });
}

/** The conversation as one text, for clients that take a single prompt. It never begins with the text itself, which a client could take for a command. */
export function asPrompt(messages: readonly Message[]): string {
  const [only] = messages;
  if (messages.length === 1 && only?.role === "user") return `The input follows.\n\n${only.text}`;
  const lines = plainHistory(messages).map((message) => JSON.stringify({ role: message.role, text: "text" in message ? message.text : "" }));
  return `The conversation so far, one JSON object per line. Give the next answer of the assistant.\n${lines.join("\n")}`;
}

export async function* fromEnvelope(events: AsyncIterable<RawEvent>, wires: ReadonlyMap<string, JsonSchema>): AsyncGenerator<RawEvent> {
  let answer = "";
  let responseId: string | undefined;
  for await (const event of events) {
    if (event.type === "text_delta") {
      answer += event.text;
      continue;
    }
    if (event.type === "response_meta") responseId = event.responseId;
    if (event.type !== "stop" || event.reason !== "end") {
      yield event;
      continue;
    }
    const parsed = parseJson(answer);
    const turn = parsed.ok ? (parsed.value as { text?: unknown; tool_calls?: unknown } | null) : null;
    if (typeof turn?.text !== "string" || !Array.isArray(turn.tool_calls)) throw new Failure("malformed_output", "the answer is not the agreed JSON object", { raw: event.raw });
    const calls = (turn.tool_calls as { name?: unknown; arguments?: unknown }[]).map((call, index) => {
      if (typeof call?.name !== "string") throw new Failure("malformed_output", "a tool call has no name", { raw: event.raw });
      const wire = wires.get(call.name);
      return { id: `${responseId ?? "turn"}/${index}`, name: call.name, arguments: wire ? dropNulls(call.arguments, wire) : call.arguments };
    });
    if (turn.text !== "") yield { type: "text_delta", text: turn.text };
    for (const call of calls) yield { type: "tool_call", call };
    yield { type: "stop", reason: calls.length > 0 ? "tool_use" : "end", raw: event.raw };
  }
}
