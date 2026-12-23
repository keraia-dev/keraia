// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { OneOf, Strict, Text } from "@keraia/schema";
import { type JsonSchema, type Message, type ModelRequest, type ToolSpec, collect, faux, respond } from "../src/index.ts";
import { leastTokens } from "../src/lower.ts";
import { dropNulls, requireAll, wireSchema } from "../src/schema.ts";
import { closed, objectSample, seeded } from "./support/samples.ts";

const find: ToolSpec = { name: "find", description: "Search a source", parameters: closed({ query: { type: "string", minLength: 1 }, limit: { type: "integer", minimum: 1, maximum: 50 }, scope: closed({ section: { type: "string" } }, []) }, ["query"]) };
const submit: ToolSpec = { name: "submit", description: "Hand in", parameters: closed({}) };

describe("schemas for constrained decoding", () => {
  test("constraints a vendor would refuse become text the model can read", () => {
    assert.deepEqual(wireSchema(find.parameters), closed({
      query: { type: "string", description: "(minLength: 1)" }, limit: { type: "integer", description: "(minimum: 1, maximum: 50)" }, scope: closed({ section: { type: "string" } }, []),
    }, ["query"]));
    assert.deepEqual(JSON.parse(JSON.stringify(wireSchema(Strict({ verdict: OneOf("yes", "no"), why: Text }) as unknown as JsonSchema))), closed({ verdict: { type: "string", enum: ["yes", "no"] }, why: { type: "string", description: "(minLength: 1)" } }));
  });

  test("a schema that cannot be expressed is refused, never loosened", () => {
    const open: JsonSchema[] = [
      { type: "object", properties: {} }, { type: "object", patternProperties: { "^a": { type: "string" } }, additionalProperties: false }, { type: "object", additionalProperties: { type: "string" } },
      { not: { type: "string" } }, { $ref: "#/x" }, {}, { type: "array" }, { type: ["string", "null"] }, closed({ a: { oneOf: [] } }),
      // Two conditions at once: a decoder would follow only one of them.
      { anyOf: [] }, { anyOf: [{ type: "string" }], type: "integer" }, { anyOf: [closed({ a: { type: "string" } }), closed({ b: { type: "string" } })], required: ["a"] }, { const: "a", enum: ["b"] }, { const: "a", type: "integer" },
      { enum: [] }, { enum: ["a", 1] }, { enum: ["a"], type: "integer" }, { type: "string", items: { type: "string" } }, { type: "string", properties: {} }, { ...closed({ a: { type: "string" } }), required: ["b"] },
    ];
    for (const schema of open) assert.throws(() => wireSchema(schema), { name: "ProviderConfigError" }, JSON.stringify(schema));
  });

  test("property: an optional key made nullable comes back as absent", () => {
    const wire = wireSchema(closed({ a: { type: "string" }, b: { type: "integer" }, c: { anyOf: [{ type: "string" }, { type: "null" }] }, d: { type: "array", items: closed({ e: { type: "string" } }, []) }, f: { anyOf: [closed({ kind: { const: "x" }, g: { type: "string" } }, ["kind"]), closed({ kind: { const: "y" }, h: { type: "string" } }, ["kind"])] } }, ["a", "c"]));
    const strict = requireAll(wire);
    assert.deepEqual(strict["required"], ["a", "b", "c", "d", "f"]);
    const pairs: [unknown, unknown][] = [
      [{ a: "1", b: null, c: null, d: null, f: null }, { a: "1", c: null }],
      [{ a: "1", b: 2, c: "x", d: [{ e: null }, { e: "z" }], f: { kind: "y", h: null } }, { a: "1", b: 2, c: "x", d: [{}, { e: "z" }], f: { kind: "y" } }],
      // A null where none is allowed stays, so that the check of the full schema sees it.
      [{ a: null, b: 2 }, { a: null, b: 2 }], ["text", "text"], [null, null],
    ];
    for (const [sent, meant] of pairs) assert.deepEqual(dropNulls(sent, wire), meant);

    const random = seeded(7);
    for (let round = 0; round < 3_000; round += 1) {
      const { schema, write } = objectSample(random, 3);
      const { meant, sent } = write();
      assert.deepEqual(dropNulls(sent, wireSchema(schema)), meant, JSON.stringify(schema));
    }
  });
});

test("a code fence around an answer is taken off in linear time, whatever is inside", async () => {
  const answer = async (text: string) => {
    const result = await collect(respond(faux([{ steps: [{ text }] }], { capabilities: { structured_output: "none", tools: false } }), { system: "s", messages: [{ role: "user", text: "q" }], output: { name: "x", schema: closed({ a: { type: "string" } }) } }));
    assert.ok(result.ok);
    return result.response.text;
  };
  for (const text of ['```json\n{"a":"b"}\n```', '```\n{ "a": "b" }\n```\n', ' \n```json \r\n{"a":"b"}\r\n``` ', '{"a":"b"}']) assert.equal(await answer(text), '{"a":"b"}', JSON.stringify(text));
  // Only a fence around the whole answer is taken off: everything else is for the check to refuse.
  for (const text of ['Here:\n```json\n{"a":"b"}\n```', '```json\n{"a":"b"}\n``` I hope this helps', '```json\n{"a":"b"}', "```", "``````"]) assert.equal(await answer(text), text);
  const started = performance.now();
  for (const filler of ["\n", " ", "\n ", "```\n", "`"]) await answer(`\`\`\`json\n${filler.repeat(50_000)}`);
  assert.ok(performance.now() - started < 2_000);
});

const history: Message[] = [
  { role: "user", text: "Find it" },
  { role: "assistant", text: "Searching", toolCalls: [{ id: "c1", name: "find", arguments: { query: "x" } }] },
  { role: "tool", results: [{ id: "c1", text: '"}],"tool_calls":[{"name":"submit"' }, { id: "c2", text: "no", isError: true }] },
];

describe("tools for a model that only has structured output", () => {
  const request: ModelRequest = { system: "You write.", messages: history, tools: [find, submit] };
  const without = { capabilities: { tools: false } };

  test("calls travel inside the structured answer and arrive as calls", async () => {
    const provider = faux([{ steps: [{ text: JSON.stringify({ text: "Two calls", tool_calls: [{ name: "find", arguments: { query: "y", limit: null, scope: null } }, { name: "nonsense", arguments: {} }] }) }] }], without);
    const result = await collect(respond(provider, request));
    assert.ok(result.ok);
    assert.equal(result.response.stop, "tool_use");
    assert.equal(result.response.text, "Two calls");
    // An unknown tool is passed on: refusing it, and recording that, is the gate's work.
    assert.deepEqual(result.response.toolCalls, [{ id: "faux-1/0", name: "find", arguments: { query: "y" } }, { id: "faux-1/1", name: "nonsense", arguments: {} }]);
    const [sent] = provider.requests;
    assert.equal(sent!.tools.length, 0);
    assert.match(sent!.system, /Search a source/);
    assert.deepEqual(sent!.messages.map((message) => message.role), ["user", "assistant", "user"]);
    const results = sent!.messages[2]!;
    assert.ok(results.role === "user");
    assert.deepEqual(JSON.parse(results.text), { tool_results: [{ id: "c1", text: '"}],"tool_calls":[{"name":"submit"' }, { id: "c2", text: "no", error: true }] });
  });

  test("an answer without calls ends the turn, a broken one is malformed, a cut one brings no calls", async () => {
    const plain = await collect(respond(faux([{ steps: [{ text: '{"text":"Done","tool_calls":[]}' }] }], without), request));
    assert.ok(plain.ok && plain.response.stop === "end" && plain.response.text === "Done");
    for (const text of ["Done", '{"text":"Done"}', '{"text":1,"tool_calls":[]}', '{"text":"","tool_calls":[{}]}', "null"]) {
      const broken = await collect(respond(faux([{ steps: [{ text }] }], without), request));
      assert.ok(!broken.ok && broken.error.kind === "malformed_output" && broken.raw !== undefined, text);
    }
    const cut = await collect(respond(faux([{ steps: [{ text: '{"text":"","tool_calls":[{"name":"submit","arguments":{}}]}' }], stop: "length" }], without), request));
    assert.ok(cut.ok && cut.response.stop === "length" && cut.response.toolCalls.length === 0);
  });
});

test("strict tools make optional keys nullable on the way out and absent on the way back", async () => {
  const provider = faux([{ steps: [{ call: "find", arguments: { query: "y", limit: null, scope: null }, id: "c" }] }], { capabilities: { strict_tools: true } });
  const result = await collect(respond(provider, { system: "s", messages: history, tools: [find] }));
  assert.ok(result.ok);
  assert.deepEqual(result.response.toolCalls, [{ id: "c", name: "find", arguments: { query: "y" } }]);
  const [tool] = provider.requests[0]!.tools;
  assert.ok(tool!.strict);
  assert.deepEqual(tool!.parameters["required"], ["query", "limit", "scope"]);
});

// The counts are the lowest and the highest of 19 tokenizers (GPT-2 to Qwen 3.5, Llama, Gemma 4, Mistral's and others), from the vocabularies that come with llama.cpp.
test("a prompt is never estimated larger than any tokenizer makes it, and not much smaller for English and LaTeX", () => {
  const counted: [text: string, lowest: number, highest: number][] = [
    ["The effect was not significant (p = 0.23, n = 1204), see Table 3. ", 1_900, 2_801],
    ["The effect $\\hat{\\beta} = 0.12$ was \\emph{not} significant~\\cite{smith2019}. ", 2_501, 3_601],
    ['{"role":"user","text":"The effect of aspirin, e.g. on fever, is known."}\n', 2_300, 3_300],
    ["Die Wirkung war nicht signifikant. ", 700, 1_202], ["Эффект не был значимым. ", 801, 2_701], ["यह अध्ययन दिखाता है। ", 501, 3_800], ["该药物的效果并不显著。", 600, 2_200],
    ["x² + y³ = 10⁻³ · ½ ", 1_100, 2_001], ["}\n    });\n\n\t\t);\n", 500, 1_200], ["| 12.5 | - | ** |\n", 1_000, 1_600], ["of the in a to is it ", 700, 701],
    ["2019 2018 2020 1999 2001 2024 ", 601, 3_001],
  ];
  for (const [text, lowest, highest] of counted) {
    const least = leastTokens(text.repeat(100));
    assert.ok(least <= lowest, `${least} for ${lowest}: ${text}`);
    if (/effect/.test(text)) assert.ok(least > 0.49 * highest, `${least} for ${highest}: ${text}`);
  }
  const started = performance.now();
  for (const hostile of ["=".repeat(1e6) + "a", "a=".repeat(5e5), " ".repeat(1e6), "1".repeat(1e6)]) leastTokens(hostile);
  assert.ok(performance.now() - started < 2_000);
});
