// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Strict, Text } from "@keraia/schema";
import { type ModelConfig, type ModelRequest, type StreamEvent, callRole, collect, createProvider, respond } from "../../src/index.ts";
import { recordedTurn } from "../../src/protocols/record.ts";
import { type Answer, type SseEvent, json, serve, sse } from "../support/server.ts";
import { FINISH_REASONS, chunk, google, says, stop, usageMetadata } from "./google.ts";

const env = { GEMINI_API_KEY: "AIza-INVENTED-0123456789" };
const at = (url: string, more: Partial<ModelConfig> = {}) => createProvider({ provider: "gemini", model: "gemini-helium", base_url: `${url}/v1beta`, api_key_env: "GEMINI_API_KEY", ...more }, { env });
const once = { retry: { maxRetries: 0 } };
const ask: ModelRequest = { system: "You check.", messages: [{ role: "user", text: "Go" }] };
const read = { name: "read", description: "Read a source", parameters: { type: "object", properties: { source: { type: "string" } }, required: ["source"], additionalProperties: false } };
const withTool: ModelRequest = { ...ask, tools: [read] };
const call = (source: string, more: object = {}, id: string | undefined = `c-${source}`) => ({ functionCall: { ...(id && { id }), name: "read", args: { source } }, ...more });

const run = async (events: readonly SseEvent[], request = ask, more: Partial<ModelConfig> = {}) => {
  await using server = await google([says(...events)]);
  const result = await collect(respond(at(server.url, more), request, once));
  return { result, seen: server.seen[0]!, body: server.seen[0]?.body ?? {} };
};
const good = async (...given: Parameters<typeof run>) => {
  const { result, ...sent } = await run(...given);
  assert.ok(result.ok, JSON.stringify(result));
  return { ...sent, usage: result.usage, response: result.response };
};
const failed = async (...given: Parameters<typeof run>) => {
  const { result } = await run(...given);
  assert.ok(!result.ok, JSON.stringify(result));
  return result.error;
};

describe("gemini", () => {
  test("reads text, thoughts, usage, model and response ID from the stream", async () => {
    await using server = await google([says(chunk([{ text: "Hm", thought: true }]), chunk([{ text: "Hel" }]), stop([{ text: "lo" }]))]);
    const events: StreamEvent[] = [];
    for await (const event of at(server.url).stream(ask)) events.push(event);
    assert.deepEqual(events.slice(0, -1), [
      { type: "response_meta", model: "gemini-helium", family: "google/gemini", responseId: "r-1" }, { type: "reasoning_delta", text: "Hm" }, { type: "text_delta", text: "Hel" },
      // The prompt includes the cached tokens, the answer does not include the thoughts.
      { type: "usage", usage: { input: 40, output: 37, cacheRead: 60, cacheWrite: 0 } }, { type: "text_delta", text: "lo" },
    ]);
    const end = events.at(-1)!;
    assert.ok(end.type === "stop" && end.reason === "end");
    assert.deepEqual(JSON.parse(end.raw), {
      responseId: "r-1", modelVersion: "gemini-helium", candidates: [{ content: { role: "model", parts: [{ text: "Hm", thought: true }, { text: "Hello" }] }, finishReason: "STOP" }], usageMetadata,
    });
  });

  test("sends what Google documents, stores nothing and has no tool of the server", async () => {
    const { body, seen } = await good([stop([{ text: "x" }])], {
      ...withTool, effort: "xhigh", cacheKey: "s1", messages: [
        { role: "user", text: "Go" }, { role: "assistant", text: "", toolCalls: [{ id: "c1", name: "read", arguments: { source: "a" } }, { id: "c2", name: "read", arguments: { source: "b" } }] },
        { role: "tool", results: [{ id: "c1", text: "found" }, { id: "c2", text: "gone", isError: true }] },
      ],
    });
    assert.equal(seen.path, "/v1beta/models/gemini-helium:streamGenerateContent?alt=sse");
    assert.deepEqual(body, {
      store: false, systemInstruction: { parts: [{ text: "You check." }] },
      contents: [
        { role: "user", parts: [{ text: "Go" }] },
        // What Google offers for calls that its model did not make: without a signature it refuses the history.
        { role: "model", parts: [call("a", { thoughtSignature: "skip_thought_signature_validator" }, "c1"), call("b", {}, "c2")] },
        { role: "user", parts: [{ functionResponse: { id: "c1", name: "read", response: { output: "found" } } }, { functionResponse: { id: "c2", name: "read", response: { error: "gone" } } }] },
      ],
      tools: [{ functionDeclarations: [{ name: "read", description: "Read a source", parametersJsonSchema: read.parameters }] }],
      toolConfig: { functionCallingConfig: { mode: "VALIDATED" } },
      generationConfig: { maxOutputTokens: 65_536, thinkingConfig: { includeThoughts: true, thinkingLevel: "XHIGH" } },
    });
  });

  test("Google Cloud gets no field that it does not know", async () => {
    // The address is what tells the two apart, so the request goes to the real name and is answered here.
    const real = globalThis.fetch;
    await using server = await google([says(stop([{ text: "x" }]))], "cloud");
    const asked: string[] = [];
    globalThis.fetch = ((url: URL, init: RequestInit) => {
      asked.push(String(url));
      return real(`${server.url}${url.pathname}${url.search}`, init);
    }) as typeof fetch;
    try {
      for (const host of ["aiplatform.googleapis.com", "europe-west4-aiplatform.googleapis.com"]) {
        const provider = createProvider({ provider: "gemini", model: "gemini-helium", base_url: `https://${host}/v1/publishers/google/`, api_key_env: "GEMINI_API_KEY" }, { env });
        const result = await collect(respond(provider, withTool, once));
        assert.ok(result.ok, JSON.stringify(result));
      }
    } finally {
      globalThis.fetch = real;
    }
    assert.equal(asked[0], "https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-helium:streamGenerateContent?alt=sse");
    assert.ok(server.seen.every(({ body }) => !("store" in body)));
  });

  test("a structured answer uses Google's own mode for it", async () => {
    await using server = await google([says(chunk([{ text: '{"verdict":' }]), stop([{ text: '"supported","note":null}' }]))]);
    const role = await callRole({ provider: at(server.url), system: "s", prompt: "p", output: { name: "x", schema: Strict({ verdict: Text }) } });
    assert.ok(!role.ok, "the answer has a key too many");
    const { response, body } = await good([stop([{ text: '{"verdict":"supported"}' }])], { ...ask, output: { name: "x", schema: { type: "object", properties: { verdict: { type: "string" }, note: { type: "string" } }, required: ["verdict"], additionalProperties: false } } });
    assert.equal(response.text, '{"verdict":"supported"}');
    assert.equal(body["generationConfig"].responseMimeType, "application/json");
    assert.deepEqual(body["generationConfig"].responseJsonSchema.required, ["verdict", "note"]);
    assert.ok(!("tools" in body));
  });

  test("an effort reaches the model as it was asked for, or nothing is sent", async () => {
    for (const effort of ["low", "medium", "high", "xhigh"] as const) assert.equal((await good([stop([{ text: "x" }])], { ...ask, effort })).body["generationConfig"].thinkingConfig.thinkingLevel, effort.toUpperCase());
    await using server = await google([says(stop([{ text: "x" }]))]);
    const result = await collect(respond(at(server.url), { ...ask, effort: "max" }, once));
    assert.ok(!result.ok && result.error.kind === "invalid_request");
    assert.equal(server.seen.length, 0);
    // A model that nobody described may refuse every setting for thoughts.
    const plain = { model: "gemma-9", capabilities: { context_window: 100_000 } };
    assert.ok(!("thinkingConfig" in (await good([stop([{ text: "x" }], "STOP", { model: "gemma-9" })], ask, plain)).body["generationConfig"]));
  });

  test("tools can be forbidden or forced, and their schemas left loose", async () => {
    const mode = async (request: ModelRequest, capabilities: object = {}) => (await good([stop([call("a")])], request, { capabilities }).catch(async () => run([stop([{ text: "{}" }])], request, { capabilities }))).body["toolConfig"].functionCallingConfig;
    assert.deepEqual(await mode({ ...withTool, toolChoice: "none" }), { mode: "NONE" });
    assert.deepEqual(await mode(withTool, { strict_tools: false }), { mode: "AUTO" });
    assert.deepEqual(await mode({ ...ask, output: { name: "read", schema: read.parameters } }, { structured_output: "none" }), { mode: "ANY", allowedFunctionNames: ["read"] });
  });

  test("tool calls come only from a complete answer that ended in order to call them", async () => {
    const { response } = await good([chunk([{ text: "Reading" }]), chunk([call("a", { thoughtSignature: "S" })]), stop([call("b")])], withTool);
    assert.deepEqual([response.stop, response.text, response.toolCalls], ["tool_use", "Reading", [{ id: "c-a", name: "read", arguments: { source: "a" } }, { id: "c-b", name: "read", arguments: { source: "b" } }]]);
    for (const [finish, reason] of [["MAX_TOKENS", "truncated"], ["CONTINUATION", "truncated"], ["SAFETY", "refused"]] as const) {
      const { response: cut } = await good([chunk([call("a", { thoughtSignature: "S" })]), stop(undefined, finish)], withTool);
      assert.deepEqual([cut.toolCalls, cut.discarded], [[], [{ id: "c-a", name: "read", reason }]], finish);
    }
    // Models before Gemini 3 give their calls no ID, and a tool without parameters has no `args`.
    const loose = await good([stop([call("a", {}, ""), call("b", {}, "")])], withTool);
    assert.deepEqual(loose.response.toolCalls.map(({ id }) => id), ["call-0", "call-1"]);
    const bare = await good([stop([{ functionCall: { id: "c1", name: "list" } }])], { ...ask, tools: [{ name: "list", description: "", parameters: { type: "object", properties: {}, required: [], additionalProperties: false } }] });
    assert.deepEqual(bare.response.toolCalls, [{ id: "c1", name: "list", arguments: {} }]);
    for (const broken of [{ functionCall: { id: "c1", args: {} } }, { functionCall: { id: "c1", name: "read", partialArgs: [{ jsonPath: "$.source", stringValue: "a" }], willContinue: true } }]) {
      assert.equal((await failed([stop([broken])], withTool)).kind, "malformed_output");
    }
  });

  test("a turn goes back with its signatures, part by part as it came", async () => {
    // The rules of Google: every part back unchanged, no signed part joined with another one.
    const events = [
      chunk([{ text: "Think", thought: true }]), chunk([{ text: "ing", thought: true }]), chunk([{ text: "I re" }]), chunk([{ text: "ad" }]), chunk([{ text: " it.", thoughtSignature: "S1" }]), chunk([{ text: " Now" }]),
      chunk([call("a", { thoughtSignature: "S2" }), call("b")]), stop([{ text: "", thoughtSignature: "S3" }]),
    ];
    const { response } = await good(events, withTool);
    assert.equal(response.text, "I read it. Now");
    const parts = [
      { text: "Thinking", thought: true }, { text: "I read" }, { text: " it.", thoughtSignature: "S1" }, { text: " Now" }, call("a", { thoughtSignature: "S2" }), call("b"), { text: "", thoughtSignature: "S3" },
    ];
    const next: ModelRequest = { ...withTool, messages: [...ask.messages, { role: "assistant", text: response.text, toolCalls: response.toolCalls, native: response.native! }, { role: "tool", results: [{ id: "c-a", text: "1" }, { id: "c-b", text: "2" }] }] };
    const { body } = await good([stop([{ text: "x" }])], next);
    assert.deepEqual(body["contents"][1], { role: "model", parts });
    assert.deepEqual(body["contents"][2].parts.map(({ functionResponse }: { functionResponse: { id: string; name: string } }) => [functionResponse.id, functionResponse.name]), [["c-a", "read"], ["c-b", "read"]]);
    // The record holds enough to make the same turn again in another process.
    assert.deepEqual(recordedTurn("gemini", response.raw, response.toolCalls.map(({ id }) => id)), response.native);
  });

  test("the IDs that calls were given here go back as well", async () => {
    const { response } = await good([stop([call("a", { thoughtSignature: "S" }, "")])], withTool);
    const { body } = await good([stop([{ text: "x" }])], { ...withTool, messages: [...ask.messages, { role: "assistant", text: "", native: response.native! }, { role: "tool", results: [{ id: "call-0", text: "1" }] }] });
    assert.equal(body["contents"][1].parts[0].functionCall.id, "call-0");
    assert.deepEqual(recordedTurn("gemini", response.raw, ["call-0"]), response.native);
  });

  test("a result without its call, and a turn without content, are never sent", async () => {
    await using server = await google([says(stop([{ text: "x" }]))]);
    const orphan = await collect(respond(at(server.url), { ...withTool, messages: [...ask.messages, { role: "tool", results: [{ id: "c9", text: "1" }] }] }, once));
    assert.ok(!orphan.ok && orphan.error.kind === "invalid_request");
    assert.equal(server.seen.length, 0);
    const { body } = await good([stop([{ text: "x" }])], { ...ask, messages: [...ask.messages, { role: "assistant", text: "" }, { role: "user", text: "Well?" }] });
    assert.deepEqual(body["contents"].map(({ role }: { role: string }) => role), ["user", "user"]);
  });

  test("every reason to stop has one meaning, and those without a usable answer are errors", async () => {
    const meanings: Record<string, string> = {
      STOP: "end", MAX_TOKENS: "length", CONTINUATION: "length", SAFETY: "refusal", RECITATION: "refusal", LANGUAGE: "refusal", BLOCKLIST: "refusal", PROHIBITED_CONTENT: "refusal", SPII: "refusal", MODEL_ARMOR: "refusal", ESCALATION: "refusal",
    };
    for (const finish of [...FINISH_REASONS, "NEW_REASON", "toString", "constructor"]) {
      const { result } = await run([chunk([{ text: "Half" }]), chunk(undefined, { finishReason: finish, finishMessage: "why" })]);
      if (Object.hasOwn(meanings, finish)) assert.ok(result.ok && result.response.stop === meanings[finish], finish);
      else assert.ok(!result.ok && result.error.kind === "malformed_output" && result.error.detail.includes(finish) && result.error.detail.includes("why"), `${finish} ${JSON.stringify(result)}`);
    }
  });

  test("a prompt that was blocked is no answer", async () => {
    for (const blockReason of ["SAFETY", "OTHER", "BLOCKLIST", "PROHIBITED_CONTENT", "JAILBREAK"]) {
      const { result } = await run([{ promptFeedback: { blockReason }, modelVersion: "gemini-helium", responseId: "r", usageMetadata: { promptTokenCount: 9, totalTokenCount: 9 } }]);
      assert.ok(!result.ok);
      assert.deepEqual([result.error.kind, result.error.retryable, result.error.detail.includes(blockReason)], ["content_policy", false, true]);
      assert.equal(result.usage?.input, 9);
    }
  });

  test("an answer with anything from a tool of the server is refused, for nobody asked for one", async () => {
    const parts = [{ toolCall: { toolType: "GOOGLE_SEARCH_WEB", id: "t" } }, { executableCode: { language: "PYTHON", code: "1" } }, { codeExecutionResult: { outcome: "OUTCOME_OK" } }, { inlineData: { mimeType: "image/png", data: "" } }, { somethingNew: {} }];
    for (const part of parts) assert.equal((await failed([chunk([part]), stop([{ text: "x" }])])).kind, "malformed_output", JSON.stringify(part));
    for (const found of [{ groundingMetadata: { webSearchQueries: ["q"] } }, { urlContextMetadata: { urlMetadata: [{ retrievedUrl: "https://example.org" }] } }]) {
      const error = await failed([chunk([{ text: "x" }], found), stop()]);
      assert.ok(error.kind === "malformed_output" && error.detail.includes(Object.keys(found)[0]!), JSON.stringify(error));
    }
    // An empty report says that nothing was used.
    await good([chunk([{ text: "x" }], { groundingMetadata: {} }), stop()]);
  });

  test("an answer without its finish reason was cut off", async () => {
    for (const events of [[], [chunk([{ text: "The effect was not" }])]]) {
      const error = await failed(events);
      assert.deepEqual([error.kind, error.retryable], ["transport", true]);
    }
    await using server = await serve(sse([chunk([{ text: "Half" }])], "cut"));
    const result = await collect(respond(at(server.url), ask, once));
    assert.ok(!result.ok && result.error.kind === "transport");
  });

  test("an event that is not JSON, or says one thing twice, is malformed", async () => {
    for (const line of ["{", "[]", "null", '{"candidates":[{"finishReason":"STOP","finishReason":"SAFETY"}]}']) {
      await using server = await serve((response) => { response.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${line}\n\n`); });
      const result = await collect(respond(at(server.url), ask, once));
      assert.ok(!result.ok && result.error.kind === "malformed_output", line);
    }
  });

  test("usage counts thoughts, tool prompts and what only the total shows, and is absent when nobody reported it", async () => {
    const of = async (reported: object | undefined) => (await run([stop([{ text: "x" }], "STOP", { usageMetadata: reported })])).result.usage;
    assert.deepEqual(await of({ promptTokenCount: 10, candidatesTokenCount: 2, thoughtsTokenCount: 5, toolUsePromptTokenCount: 3, totalTokenCount: 20 }), { input: 13, output: 7, cacheRead: 0, cacheWrite: 0 });
    assert.deepEqual(await of({ promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 50 }), { input: 10, output: 40, cacheRead: 0, cacheWrite: 0 });
    assert.deepEqual(await of({ promptTokenCount: 10, totalTokenCount: 50 }), { input: 10, output: 40, cacheRead: 0, cacheWrite: 0 });
    assert.deepEqual(await of({ promptTokenCount: 10, candidatesTokenCount: 2 }), { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 });
    assert.deepEqual(await of({ promptTokenCount: 10, candidatesTokenCount: 2, thoughtsTokenCount: 5 }), { input: 10, output: 7, cacheRead: 0, cacheWrite: 0 });
    for (const none of [undefined, {}, { promptTokenCount: 10 }, { candidatesTokenCount: 2 }, { promptTokenCount: "10", candidatesTokenCount: "2" }]) assert.equal(await of(none), undefined, JSON.stringify(none));
  });

  test("another model that answers is found out", async () => {
    // Google sends requests for a model it has retired to a newer one.
    await using server = await google([says(stop([{ text: '{"a":"x"}' }], "STOP", { model: "gemini-3.8-flash" }))]);
    const role = await callRole({ provider: at(server.url, { model: "gemini-3.7-flash", capabilities: { structured_output: "json_schema" } }), system: "s", prompt: "p", output: { name: "x", schema: Strict({ a: Text }) } });
    assert.ok(!role.ok && role.failure.kind === "model_mismatch");
    const { response } = await good([chunk([{ text: "x" }]), stop([{ text: "y" }], "STOP", { model: "gemini-3.8-flash" })]);
    assert.equal(response.model, "unknown");
    const silent = await good([{ candidates: [{ content: { parts: [{ text: "x" }] }, finishReason: "STOP" }] }]);
    assert.equal(silent.response.model, "unknown");
  });

  test("errors are sorted by what can be done about them", async () => {
    const error = (code: number, status: string, details: object[] = []) => ({ error: { code, message: "why", status, details } });
    const key = [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID", domain: "googleapis.com" }];
    const wait = [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "34.5s" }];
    const cases: [number, unknown, string, boolean, number?][] = [
      [400, error(400, "INVALID_ARGUMENT"), "invalid_request", false], [400, error(400, "INVALID_ARGUMENT", key), "auth", false], [400, error(400, "FAILED_PRECONDITION"), "invalid_request", false],
      [402, error(402, "RESOURCE_EXHAUSTED"), "quota", false], [403, error(403, "PERMISSION_DENIED"), "auth", false], [404, error(404, "NOT_FOUND"), "invalid_request", false],
      [429, error(429, "RESOURCE_EXHAUSTED", wait), "rate_limited", true, 34_500], [500, error(500, "INTERNAL"), "server_error", true], [503, error(503, "UNAVAILABLE"), "server_error", true], [504, error(504, "DEADLINE_EXCEEDED"), "server_error", true],
      [400, [error(400, "INVALID_ARGUMENT", key)], "auth", false], [502, "a page of a proxy", "server_error", true],
    ];
    for (const [status, body, kind, retryable, retryAfterMs] of cases) {
      await using server = await serve(json(status, body));
      const result = await collect(respond(at(server.url), ask, once));
      assert.ok(!result.ok);
      assert.deepEqual([result.error.kind, result.error.retryable, result.error.status, result.error.retryAfterMs], [kind, retryable, status, retryAfterMs], JSON.stringify(body));
      assert.equal(server.seen.length, 1);
      // The same in the middle of an answer, where only the event has the number.
      if (typeof body !== "object" || Array.isArray(body)) continue;
      const inside = await failed([chunk([{ text: "Half" }]), body as SseEvent]);
      assert.deepEqual([inside.kind, inside.retryable, inside.retryAfterMs], [kind, retryable, retryAfterMs], JSON.stringify(body));
    }
  });

  test("the name of a model is a name, not a part of the address", async () => {
    await using server = await serve(json(500, {}));
    await collect(respond(at(server.url, { model: "../files/x?key=1#" }), ask, once));
    assert.equal(server.seen[0]!.path, "/v1beta/models/..%2Ffiles%2Fx%3Fkey%3D1%23:streamGenerateContent?alt=sse");
  });

  test("a server that nobody can reach is a transport error without its address", async () => {
    const server = await serve();
    await server[Symbol.asyncDispose]();
    const result = await collect(respond(at(server.url), ask, once));
    assert.ok(!result.ok && result.error.kind === "transport" && !result.error.detail.includes("127.0.0.1"), JSON.stringify(result));
  });

  test("the answer is over with its finish reason, also when the connection stays open", async () => {
    const held: Answer = sse([stop([{ text: "x" }])], "hold");
    await using server = await serve(held);
    assert.ok((await collect(respond(at(server.url), ask, once))).ok);
    await server.hungUp;
  });
});
