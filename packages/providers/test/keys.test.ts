// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { inspect } from "node:util";
import { type ModelConfig, type StreamEvent, collect, createProvider, respond } from "../src/index.ts";
import { privateParts, redactor } from "../src/failure.ts";
import { type Answer, type SseEvent, json, serve, sse } from "./support/server.ts";

const KEY = "my-Private.Key_0123456789";
const ask = { system: "s", messages: [{ role: "user" as const, text: "q" }] };
const saved = { ...process.env };
afterEach(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
});

const configs = (url: string): ModelConfig[] => [
  { provider: "anthropic", model: "claude-opus-5-6", base_url: url, api_key_env: "THE_KEY" },
  { provider: "openai-chat", model: "qwen3:32b", base_url: `${url}/v1`, api_key_env: "THE_KEY" },
];
/** Echoes the credentials of the request in its headers, its body and the address, like a careless proxy. */
const echo = (status: number): Answer => (response, seen) => {
  const sent = `${String(seen.headers["x-api-key"])} ${String(seen.headers.authorization)}`;
  json(status, { type: "error", error: { type: "invalid_request_error", message: `bad key ${sent}`, code: sent }, sent }, { "x-echo": sent })(response, seen);
};
const echoStream: Answer = (response, seen) => {
  const sent = `${String(seen.headers["x-api-key"])} ${String(seen.headers.authorization)}`;
  if (seen.path.includes("messages")) {
    sse([
      { type: "message_start", message: { id: sent, model: `m ${sent}`, content: [], usage: { input_tokens: 1, output_tokens: 1 }, sent } }, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: sent } }, { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } }, { type: "message_stop" },
    ])(response, seen);
  } else sse([{ id: sent, model: sent, choices: [{ index: 0, delta: { content: sent }, finish_reason: null }] }, { id: sent, model: sent, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }, "[DONE]"])(response, seen);
};

describe("API keys", () => {
  test("never leave the package in an event, an error or the provider itself", async () => {
    for (const answer of [echo(400), echo(401), echo(429), echo(500), echoStream]) {
      await using server = await serve(answer);
      for (const config of configs(server.url)) {
        const provider = createProvider(config, { env: { THE_KEY: KEY } });
        const events: StreamEvent[] = [];
        for await (const event of provider.stream(ask)) events.push(event);
        for (const shown of [JSON.stringify(events), inspect(events, { depth: 9 }), JSON.stringify(provider), inspect(provider, { depth: 9, showHidden: true })]) assert.ok(!shown.includes(KEY), shown);
        assert.match(JSON.stringify(events), /\[redacted\]/);
      }
      // The server did receive the key: the test would otherwise prove nothing.
      assert.ok(server.seen.every(({ headers }) => headers["x-api-key"] === KEY || headers.authorization === `Bearer ${KEY}`));
    }
  });

  test("are recognized in the spellings that servers use for them", () => {
    const key = "sk/ab+cd=ef&gh-0123456789";
    const hide = redactor(key, ...privateParts("https://someone:p%40ssword@models.example.net/v1/t-9f8e7d6c5b4a?token=qwertyuiop"));
    for (const shown of [key, encodeURIComponent(key), Buffer.from(key).toString("base64"), Buffer.from(key).toString("base64url"), "p%40ssword", "p@ssword", "qwertyuiop"]) assert.ok(!hide(`x ${shown} y`).includes(shown), shown);
    assert.equal(hide("https://api.example.net/v1 did not answer"), "https://api.example.net/v1 did not answer");
  });

  test("do not leave in pieces either, and nothing else is lost", async () => {
    // Both kinds of text of both protocols, cut into the given pieces.
    const stream = (parts: readonly string[]): Answer => (response, seen) => {
      const deltas = (content_block: object, delta: (part: string) => object, index: number): SseEvent[] => [{ type: "content_block_start", index, content_block }, ...parts.map((part) => ({ type: "content_block_delta", index, delta: delta(part) })), { type: "content_block_stop", index }];
      sse(seen.path.includes("messages") ? [
        { type: "message_start", message: { id: "m", model: "claude-opus-5-6", content: [], usage: { input_tokens: 100, output_tokens: 1 } } },
        ...deltas({ type: "thinking", thinking: "" }, (thinking) => ({ type: "thinking_delta", thinking }), 0), ...deltas({ type: "text", text: "" }, (text) => ({ type: "text_delta", text }), 1),
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } }, { type: "message_stop" },
      ] : [...parts.map((part) => ({ id: "c", model: "qwen3:32b", choices: [{ index: 0, delta: { content: part, reasoning_content: part }, finish_reason: null }] })), { id: "c", model: "qwen3:32b", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }, "[DONE]"])(response, seen);
    };
    const start = KEY.slice(0, 6);
    const cases: [string[], string][] = [
      [["a", ...KEY, "b"], "a[redacted]b"], ...Array.from({ length: KEY.length - 1 }, (_, at): [string[], string] => [[`a${KEY.slice(0, at + 1)}`, `${KEY.slice(at + 1)}b`], "a[redacted]b"]),
      // What only begins like the key is passed on whole, also at the end, also when the key itself follows.
      [["a", start, "x", start], `a${start}x${start}`], [[start, KEY.slice(0, 3), KEY.slice(3)], `${start}[redacted]`],
    ];
    for (const [parts, shown] of cases) {
      await using server = await serve(stream(parts));
      for (const config of configs(server.url)) {
        const seen: string[] = [];
        const result = await collect(respond(createProvider(config, { env: { THE_KEY: KEY } }), ask), (event) => { seen.push(JSON.stringify(event)); });
        assert.ok(result.ok);
        assert.deepEqual([result.response.text, result.response.reasoning], [shown, shown], `${config.provider} ${JSON.stringify(parts)}`);
        assert.ok(!seen.join("").includes(KEY));
      }
    }
  });

  test("a call nested so deeply that it cannot be written down is discarded, not thrown", async () => {
    const depth = 200_000;
    const call = { id: "c1", name: "read", arguments: `{"a":${"[".repeat(depth)}${"]".repeat(depth)}}` };
    await using server = await serve(sse([{ id: "c", model: "qwen3:32b", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: call.id, function: { name: call.name, arguments: call.arguments } }] }, finish_reason: "tool_calls" }] }, "[DONE]"]));
    const [, config] = configs(server.url);
    const result = await collect(respond(createProvider(config!, { env: { THE_KEY: KEY } }), ask));
    if (result.ok) assert.doesNotThrow(() => JSON.stringify([result.response.toolCalls, result.response.discarded]));
    else assert.equal(result.error.kind, "malformed_output");
  });

  test("come only from the environment variable the configuration names", () => {
    const config: ModelConfig = { provider: "anthropic", model: "claude-opus-5-6" };
    assert.throws(() => createProvider(config, { env: {} }), /ANTHROPIC_API_KEY is not set/);
    assert.throws(() => createProvider({ ...config, api_key_env: "OTHER" }, { env: { ANTHROPIC_API_KEY: KEY } }), /OTHER is not set/);
    assert.throws(() => createProvider({ provider: "openai-chat", model: "gpt-6.2-sol" }, { env: {} }), /OPENAI_API_KEY is not set/);
    for (const bad of ["short", `${KEY}\n`, `${KEY} x`, `"${KEY}"`]) {
      assert.throws(() => createProvider(config, { env: { ANTHROPIC_API_KEY: bad } }), (error: Error) => error.name === "ProviderConfigError" && !error.message.includes(bad.trim()));
    }
  });

  test("the key for Anthropic is not sent to another endpoint unless the configuration says so", async () => {
    await using server = await serve(json(500, {}));
    const config: ModelConfig = { provider: "anthropic", model: "claude-opus-5-6", base_url: server.url };
    const env = { ANTHROPIC_API_KEY: KEY };
    await collect(createProvider(config, { env }).stream(ask));
    assert.equal(server.seen[0]!.headers["x-api-key"], undefined);
    assert.ok(!JSON.stringify(server.seen).includes(KEY));
    await collect(createProvider({ ...config, api_key_env: "ANTHROPIC_API_KEY" }, { env }).stream(ask));
    assert.equal(server.seen[1]!.headers["x-api-key"], KEY);
  });

  test("an address that is no web address is a configuration error, not a connection to retry", () => {
    for (const base_url of ["localhost:11434/v1", "file:///etc/hosts", "nonsense"]) {
      for (const provider of ["anthropic", "openai-chat"] as const) {
        assert.throws(() => createProvider({ provider, model: "m", base_url }, { env: { ANTHROPIC_API_KEY: KEY } }), (error: Error) => error.name === "ProviderConfigError" && !error.message.includes(base_url));
      }
    }
  });

  test("the key for OpenAI is not sent to another endpoint unless the configuration says so", async () => {
    await using server = await serve(json(500, {}));
    for await (const _ of createProvider({ provider: "openai-chat", model: "m", base_url: server.url }, { env: { OPENAI_API_KEY: KEY } }).stream(ask)) { /* drain */ }
    assert.equal(server.seen[0]!.headers.authorization, undefined);
  });

  test("a redirect is refused, so that a key cannot follow it to another host", async () => {
    await using other = await serve(json(200, {}));
    await using server = await serve(json(307, {}, { location: `${other.url}/v1/messages` }));
    for (const config of configs(server.url)) {
      const events: StreamEvent[] = [];
      for await (const event of createProvider(config, { env: { THE_KEY: KEY } }).stream(ask)) events.push(event);
      const stop = events.at(-1)!;
      assert.ok(stop.type === "stop" && stop.reason === "error");
    }
    assert.equal(other.seen.length, 0);
  });

  test("whatever looks like a key is removed from failure details", () => {
    const redact = redactor(KEY, undefined, "");
    assert.equal(redact(`a ${KEY} b sk-ant-api03-abc_DEF c Bearer abc.def d Incorrect API key provided: sk-proj-****wxyz.`), "a [redacted] b [redacted] c [redacted] d Incorrect API key provided: [redacted]");
  });
});

test("the SDKs send only a fixed list of headers and take nothing from the environment but the named key", async () => {
  await using server = await serve(json(500, {}));
  Object.assign(process.env, {
    THE_KEY: KEY, ANTHROPIC_BASE_URL: "http://127.0.0.1:9", ANTHROPIC_AUTH_TOKEN: "env-token-1", ANTHROPIC_CUSTOM_HEADERS: "x-leak: env-leak-1", ANTHROPIC_LOG: "debug",
    OPENAI_BASE_URL: "http://127.0.0.1:9", OPENAI_ORG_ID: "env-org-1", OPENAI_PROJECT_ID: "env-project-1", OPENAI_ADMIN_KEY: "env-admin-1", OPENAI_CUSTOM_HEADERS: "x-leak: env-leak-2", OPENAI_LOG: "debug",
  });
  for (const config of configs(server.url)) for await (const _ of createProvider(config).stream(ask)) { /* drain */ }
  assert.equal(server.seen.length, 2);
  const transport = ["accept", "accept-encoding", "accept-language", "connection", "content-length", "content-type", "host", "sec-fetch-mode", "transfer-encoding", "user-agent"];
  for (const { headers } of server.seen) {
    assert.equal(headers["user-agent"], "keraia/0.1.0");
    const extra = Object.keys(headers).filter((name) => !transport.includes(name)).sort();
    assert.deepEqual(extra, headers.authorization ? ["authorization"] : ["anthropic-version", "x-api-key"]);
    assert.ok(!JSON.stringify(headers).includes("env-"));
  }
});
