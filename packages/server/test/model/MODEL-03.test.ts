// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ToolSpec } from "@keraia/providers";
import { calm, startModels } from "./support.ts";
import { PROTOCOLS, anthropic, answer, enveloped, openai, sse, vendor } from "./wire.ts";

const read: ToolSpec = { name: "read", description: "Read", parameters: { type: "object", properties: { source: { type: "string" } }, required: ["source"], additionalProperties: false } };
const request = { system: "You write.", messages: [{ role: "user" as const, text: "Go" }], tools: [read] };
const call = (id: string | undefined, source: string) => ({ ...(id !== undefined && { id }), name: "read", json: JSON.stringify({ source }) });

/** What each word means, for an answer with a complete call. */
const MEANING = {
  anthropic: {
    end_turn: "end", stop_sequence: "end", tool_use: "tool_use", max_tokens: "length", model_context_window_exceeded: "length", refusal: "refusal", pause_turn: "malformed_output",
    // Of no type, but seen or possible.
    schema_enforcement_failed: "malformed_output", something_new: "malformed_output", toString: "malformed_output", "": "malformed_output",
  },
  "openai-chat": {
    // Some local servers end a turn with calls like any other.
    stop: "tool_use", tool_calls: "tool_use", length: "length", content_filter: "refusal", function_call: "malformed_output",
    something_new: "malformed_output", constructor: "malformed_output",
  },
} as const;

for (const protocol of PROTOCOLS) {
  const meaning = Object.entries(MEANING[protocol.name as keyof typeof MEANING]);

  test(`MODEL-03 every word for the end of an answer has one meaning, and only one of them lets a call run (${protocol.name})`, calm, async () => {
    const provider = await vendor(...meaning.map(([stop]) => answer(protocol, { text: "Now", calls: [call("t1", "a")], stop })));
    const server = await startModels({ configs: { main: protocol.config(provider.url) } });
    for (const [word, expected] of meaning) {
      const { call: id, outcome } = await server.pass(server.call("main", { request }));
      assert.equal(outcome.ok ? outcome.response.stop : outcome.error.kind, expected, word);
      assert.equal(outcome.ok && outcome.response.toolCalls.length === 1, expected === "tool_use", word);
      // One attempt: asking again would give the same. The answer is kept as it came.
      const ends = server.recorded("model.responded").filter(({ data }) => data.call === id);
      assert.equal(ends.length, 1, word);
      const raw = Buffer.from(await server.ports.blobs.read(ends[0]!.data.raw!)).toString("utf8");
      assert.ok(raw.includes(JSON.stringify(word)) && raw.includes("Now"), `${word}: ${raw}`);
    }
    assert.equal(provider.seen.length, meaning.length);
  });

  test(`MODEL-03 without any word there was no end, so it is asked for again (${protocol.name})`, calm, async () => {
    // Some compatible servers write an empty word into every part before the last.
    const empty = protocol === openai ? [answer(protocol, { text: "Half", stop: "" })] : [];
    const provider = await vendor(answer(protocol, { text: "Half", stop: null }), ...empty, answer(protocol, { text: "Whole", stop: protocol.words.end }));
    const server = await startModels({ configs: { main: protocol.config(provider.url) } });
    const { outcome } = await server.pass(server.call("main", { request }));
    assert.deepEqual(outcome.ok && [outcome.response.text, outcome.response.attempt], ["Whole", 2 + empty.length]);
  });

  test(`MODEL-03 an empty answer is an answer, and nobody asks for another one (${protocol.name})`, calm, async () => {
    const provider = await vendor(answer(protocol, { stop: protocol.words.end }));
    const server = await startModels({ configs: { main: protocol.config(provider.url) } });
    const { outcome } = await server.pass(server.call("main", { request }));
    assert.deepEqual(outcome.ok && [outcome.response.stop, outcome.response.text, outcome.response.toolCalls], ["end", "", []]);
    assert.equal(provider.seen.length, 1);
  });

  test(`MODEL-03 every call has an ID of its own, however the server names them (${protocol.name})`, calm, async () => {
    const provider = await vendor(...[["t", "t", "t"], [undefined, undefined], ["", "call-0", ""]].flatMap((ids) => [answer(protocol, { calls: ids.map((id, index) => call(id, String(index))), stop: protocol.words.calls }), answer(protocol, { stop: protocol.words.end })]));
    const server = await startModels({ configs: { main: protocol.config(provider.url) } });
    for (const count of [3, 2, 3]) {
      const { outcome } = await server.pass(server.call("main", { request }));
      assert.ok(outcome.ok);
      const { toolCalls, native, text } = outcome.response;
      assert.deepEqual(toolCalls.map((made) => made.arguments), Array.from({ length: count }, (_, index) => ({ source: String(index) })));
      assert.equal(new Set(toolCalls.map(({ id }) => id)).size, count);
      assert.ok(toolCalls.every(({ id }) => id !== ""));
      // The results go back under the same IDs, or the server would refuse the whole conversation.
      const results = toolCalls.map(({ id }) => ({ id, text: "found" }));
      await server.pass(server.call("main", { request: { ...request, messages: [...request.messages, { role: "assistant", text, toolCalls, ...(native && { native }) }, { role: "tool", results }] } }));
      const sent = JSON.stringify(provider.seen.at(-1)!.body["messages"]);
      for (const { id } of toolCalls) assert.equal(sent.split(JSON.stringify(id)).length - 1, 2, `${id} in ${sent}`);
    }
  });
}

test("MODEL-03 an answer in the agreed form that is another object is malformed, and kept", calm, async () => {
  const other = enveloped.events({ text: "Now", stop: "stop" }).map((event) => JSON.parse(JSON.stringify(event).replace("tool_calls", "calls")) as typeof event);
  const provider = await vendor(sse(other));
  const server = await startModels({ configs: { main: enveloped.config(provider.url) } });
  const { outcome } = await server.pass(server.call("main", { request }));
  assert.ok(!outcome.ok && outcome.error.kind === "malformed_output" && outcome.raw?.includes("Now"));
});

test("MODEL-03 the table knows every word that the types of the SDKs have", () => {
  const types = (path: string) => readFileSync(join(import.meta.dirname, "../../../providers/node_modules", path), "utf8");
  const words = (union: string | undefined) => [...(union ?? "").matchAll(/'([^']+)'/g)].map(([, word]) => word!).sort();
  const known = (name: keyof typeof MEANING) => new Set(Object.keys(MEANING[name]));
  const ofAnthropic = words(/export type StopReason = ([^;]+);/.exec(types("@anthropic-ai/sdk/resources/messages/messages.d.ts"))?.[1]);
  const ofOpenai = words(/finish_reason: ([^;]*function_call[^;]*);/.exec(types("openai/resources/chat/completions/completions.d.ts"))?.[1]);
  assert.ok(ofAnthropic.length >= 7 && ofOpenai.length >= 5);
  for (const [words, name] of [[ofAnthropic, anthropic.name], [ofOpenai, openai.name]] as const) assert.deepEqual(words.filter((word) => !known(name as keyof typeof MEANING).has(word)), [], name);
});
