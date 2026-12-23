// SPDX-License-Identifier: AGPL-3.0-only

// The answer as its provider wants to have it back, thinking and signatures included, made again from the recorded raw
// response: a provider refuses a history in which its own turn has changed, and this process may not be the one that
// received it. The adapters in packages/providers do the same with the live stream; what they add is only the IDs of the
// calls, which are those of `tool.called`.

import { type NativeTurn, recordedTurn, withOwnIds } from "@keraia/providers";

export interface NativeCall { readonly id: string; readonly arguments: unknown }

type Json = Record<string, unknown>;

/** `undefined` if this provider needs none, or if the record is not what an adapter writes: then the turn is sent as plain text and calls. */
export function nativeTurn(provider: string, raw: string, calls: readonly NativeCall[]): NativeTurn | undefined {
  if (provider !== "anthropic" && provider !== "openai-chat") return recordedTurn(provider, raw, calls.map(({ id }) => id));
  try {
    const answer = JSON.parse(raw) as Json;
    return provider === "anthropic" ? anthropicTurn(answer["content"] as Json[], calls) : openaiTurn((answer["choices"] as Json[])[0]!["message"] as Json, calls);
  } catch {
    return undefined;
  }
}

/** The calls in the order of the answer, found by the IDs that the adapters give them. The ledger has another order: what was broken stands behind the rest. */
function inOrder(asked: readonly Json[], calls: readonly NativeCall[]): NativeCall[] {
  const known = new Map(calls.map((call) => [call.id, call]));
  const found = withOwnIds(asked.map(({ id }) => ({ id: String(id ?? "") }))).flatMap(({ id }) => known.get(id) ?? []);
  if (found.length !== asked.length || found.length !== calls.length) throw new Error("not the calls of this answer");
  return found;
}

function anthropicTurn(blocks: readonly Json[], calls: readonly NativeCall[]): NativeTurn | undefined {
  const own = inOrder(blocks.filter(({ type }) => type === "tool_use"), calls);
  let next = 0;
  const content = blocks.flatMap((block): Json[] => {
    if (block["type"] !== "tool_use") return block["type"] === "text" && block["text"] === "" ? [] : [block];
    const { input_json: _json, ...rest } = block;
    const call = own[next++]!;
    return [{ ...rest, id: call.id, input: call.arguments }];
  });
  return content.length > 0 ? { provider: "anthropic", content } : undefined;
}

function openaiTurn(message: Json, calls: readonly NativeCall[]): NativeTurn | undefined {
  const asked = (message["tool_calls"] ?? []) as (Json & { function: Json })[];
  const own = inOrder(asked, calls);
  const tools = asked.map((call, at) => ({ ...call, id: own[at]!.id, function: { ...call.function, arguments: isJson(call.function["arguments"]) ? call.function["arguments"] : "{}" } }));
  return { provider: "openai-chat", content: { ...message, ...(tools.length > 0 && { tool_calls: tools }) } };
}

function isJson(text: unknown): boolean {
  try {
    return typeof text === "string" && JSON.parse(text) !== undefined;
  } catch {
    return false;
  }
}
