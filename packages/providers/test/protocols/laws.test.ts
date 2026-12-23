// SPDX-License-Identifier: AGPL-3.0-only

// The laws that hold for every protocol, for those in src/protocols: LAWS.md names the test that proves each of them for the
// first two protocols, and these are the same questions to the others.

import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { inspect } from "node:util";
import { type Collected, type ModelConfig, type ModelRequest, type Provider, type StreamEvent, type StreamOptions, type Time, collect, createProvider, respond, systemTime } from "../../src/index.ts";
import { type Answer, type SseEvent, json, serve, sse } from "../support/server.ts";
import * as google from "./google.ts";
import * as openai from "./openai.ts";

const KEY = "my-Private.Key_0123456789";
const once = { retry: { maxRetries: 0 } };
const read = { name: "read", description: "Read", parameters: { type: "object", properties: { source: { type: "string" }, page: { type: "integer" } }, required: ["source", "page"], additionalProperties: false } };
const ask: ModelRequest = { system: "s", messages: [{ role: "user", text: "q" }] };
const withTool: ModelRequest = { ...ask, tools: [read] };
const TEXT = "p < 0.05, é 中 \u2028 \\alpha";
const ARGUMENTS = { source: "s:中ab", page: 2 };

interface Protocol {
  name: ModelConfig["provider"];
  model: string;
  keyHeader: string;
  /** What the server gets: the key as it stands in the header. */
  sent: string;
  /** An answer with these pieces of reasoning and of text. */
  told: (reasoning: readonly string[], text: readonly string[], named?: { model: string; id: string }) => SseEvent[];
  /** An answer with a text and a call. */
  called: SseEvent[];
  error: (message: string) => object;
}

const PROTOCOLS: Protocol[] = [
  {
    name: "gemini", model: "gemini-helium", keyHeader: "x-goog-api-key", sent: KEY,
    told: (reasoning, text, { model, id } = { model: "gemini-helium", id: "r-1" }) => [
      ...reasoning.map((part) => google.chunk([{ text: part, thought: true }], {}, { model, responseId: id })), ...text.map((part) => google.chunk([{ text: part }], {}, { model, responseId: id })), google.stop(undefined, "STOP", { model, responseId: id }),
    ],
    called: [google.chunk([{ text: TEXT.slice(0, 11) }]), google.chunk([{ text: TEXT.slice(11) }]), google.stop([{ functionCall: { id: "t1", name: "read", args: ARGUMENTS }, thoughtSignature: "SIG" }])],
    error: (message) => ({ error: { code: 400, message, status: message, details: [{ reason: message }] } }),
  },
  {
    name: "openai-responses", model: "gpt-6.2-sol", keyHeader: "authorization", sent: `Bearer ${KEY}`,
    told: (reasoning, text, { model, id } = { model: "gpt-6.2-sol", id: "resp_1" }) => {
      const output = [openai.reasoning(reasoning.join("")), openai.message(text.join(""))];
      return [
        { type: "response.created", response: openai.body({ id, model }) },
        ...reasoning.map((delta) => ({ type: "response.reasoning_summary_text.delta", item_id: "rs_1", output_index: 0, summary_index: 0, delta })), ...text.map((delta) => ({ type: "response.output_text.delta", item_id: "msg_1", output_index: 1, content_index: 0, delta })),
        { type: "response.completed", response: openai.body({ id, model, status: "completed", output, usage: openai.usage }) },
      ];
    },
    called: openai.answer([openai.message(TEXT), openai.call("", { call_id: "t1", arguments: JSON.stringify(ARGUMENTS) })]),
    error: (message) => ({ error: { type: "invalid_request_error", message, code: message } }),
  },
];

const saved = { ...process.env };
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
});

for (const { name, model, keyHeader, sent, told, called, error } of PROTOCOLS) {
  const config = (url: string): ModelConfig => ({ provider: name, model, base_url: `${url}/v1`, api_key_env: "THE_KEY" });
  const at = (url: string, options: StreamOptions = {}): Provider => createProvider(config(url), { env: { THE_KEY: KEY }, ...options });
  const drain = async (provider: Provider, request = ask) => {
    const events: StreamEvent[] = [];
    for await (const event of provider.stream(request)) events.push(event);
    return events;
  };

  describe(name, { timeout: 120_000 }, () => {
    test(`the key never leaves in an event, an error or the provider itself (${name})`, async () => {
      const leaky = (status: number): Answer => (response, seen) => { const echo = String(seen.headers[keyHeader]); json(status, error(`bad key ${echo}`), { "x-echo": echo })(response, seen); };
      const answers: Answer[] = [leaky(400), leaky(401), leaky(429), leaky(500), (response, seen) => sse(told([String(seen.headers[keyHeader])], [String(seen.headers[keyHeader])], { model: `m ${KEY}`, id: KEY }))(response, seen), (response, seen) => sse([error(`bad key ${String(seen.headers[keyHeader])}`) as SseEvent])(response, seen)];
      for (const answer of answers) {
        await using server = await serve(answer);
        const provider = at(server.url);
        const events = await drain(provider);
        for (const shown of [JSON.stringify(events), inspect(events, { depth: 9 }), JSON.stringify(provider), inspect(provider, { depth: 9, showHidden: true })]) assert.ok(!shown.includes(KEY), shown);
        assert.match(JSON.stringify(events), /\[redacted\]/);
        assert.equal(server.seen[0]!.headers[keyHeader], sent, "the server must have had the key");
        assert.ok(!server.seen[0]!.path.includes(KEY), "an address ends up in logs");
      }
    });

    test(`the key does not leave in pieces either, and nothing else is lost (${name})`, async () => {
      const start = KEY.slice(0, 6);
      const cases: [string[], string][] = [[["a", ...KEY, "b"], "a[redacted]b"], [[`a${KEY.slice(0, 9)}`, `${KEY.slice(9)}b`], "a[redacted]b"], [["a", start, "x", start], `a${start}x${start}`]];
      for (const [parts, shown] of cases) {
        await using server = await serve(sse(told(parts, parts)));
        const seen: string[] = [];
        const result = await collect(respond(at(server.url), ask, once), (event) => { seen.push(JSON.stringify(event)); });
        assert.ok(result.ok, JSON.stringify(result));
        assert.deepEqual([result.response.text, result.response.reasoning], [shown, shown]);
        assert.ok(!seen.join("").includes(KEY));
      }
    });

    test(`a request carries a fixed list of headers, and nothing else from the environment (${name})`, async () => {
      await using server = await serve(json(500, {}));
      Object.assign(process.env, {
        THE_KEY: KEY, OPENAI_API_KEY: "env-key-1", OPENAI_BASE_URL: "http://127.0.0.1:9", OPENAI_ORG_ID: "env-org-1", OPENAI_PROJECT_ID: "env-project-1", OPENAI_ADMIN_KEY: "env-admin-1", OPENAI_CUSTOM_HEADERS: "x-leak: env-leak-2", OPENAI_LOG: "debug",
        GEMINI_API_KEY: "env-key-2", GOOGLE_API_KEY: "env-key-3", GOOGLE_GEMINI_BASE_URL: "http://127.0.0.1:9", GOOGLE_CLOUD_PROJECT: "env-project-2",
      });
      await drain(createProvider(config(server.url)));
      const [seen] = server.seen;
      const transport = ["accept", "accept-encoding", "accept-language", "connection", "content-length", "content-type", "host", "sec-fetch-mode", "transfer-encoding", "user-agent"];
      assert.deepEqual(Object.keys(seen!.headers).filter((header) => !transport.includes(header)), [keyHeader]);
      assert.equal(seen!.headers["user-agent"], "keraia/0.1.0");
      assert.ok(!JSON.stringify(seen).includes("env-"));
    });

    test(`the key for the vendor goes to no other address unless the configuration says so (${name})`, async () => {
      assert.throws(() => createProvider({ provider: name, model }, { env: {} }), /_API_KEY is not set/);
      await using server = await serve(json(500, {}));
      await drain(createProvider({ provider: name, model, base_url: server.url }, { env: { OPENAI_API_KEY: KEY, GEMINI_API_KEY: KEY } }));
      assert.equal(server.seen[0]!.headers[keyHeader], undefined);
    });

    test(`a redirect is refused, so that a key cannot follow it (${name})`, async () => {
      await using other = await serve(json(200, {}));
      await using server = await serve(json(307, {}, { location: other.url }));
      const stop = (await drain(at(server.url))).at(-1)!;
      assert.ok(stop.type === "stop" && stop.reason === "error");
      assert.equal(other.seen.length, 0);
    });

    const whole = { text: TEXT, calls: [{ id: "t1", name: "read", arguments: ARGUMENTS }], stop: "tool_use" };
    const said = (result: Collected) => { assert.ok(result.ok, JSON.stringify(result)); return { text: result.response.text, calls: result.response.toolCalls, stop: result.response.stop }; };
    const arrive = (parts: readonly Uint8Array[], broken = false) => {
      globalThis.fetch = (async () => new Response(new ReadableStream({
        start(controller) {
          for (const part of parts) controller.enqueue(part);
          if (broken) controller.error(Object.assign(new TypeError("terminated"), { cause: Object.assign(new Error("closed"), { code: "UND_ERR_SOCKET" }) }));
          else controller.close();
        },
      }), { headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch;
    };
    // Google ends its lines with CR and LF, others with LF alone.
    const wires = ["\n", "\r\n"].map((line) => new TextEncoder().encode(called.map((event) => `${typeof event === "object" && event["type"] ? `event: ${String(event["type"])}${line}` : ""}data: ${JSON.stringify(event)}${line}${line}`).join("")));
    const ended = () => collect(respond(at("http://127.0.0.1:1"), withTool, once));

    test(`split at any byte is read as the same answer (${name})`, async () => {
      for (const bytes of wires) {
        for (let cut = 0; cut <= bytes.length; cut += 1) {
          arrive([bytes.slice(0, cut), bytes.slice(cut)]);
          assert.deepEqual(said(await ended()), whole, `split at ${cut}`);
        }
        arrive(Array.from(bytes, (byte) => Uint8Array.of(byte)));
        assert.deepEqual(said(await ended()), whole);
      }
    });

    test(`cut off at any byte is an error that can be retried, or the whole answer (${name})`, async () => {
      for (const broken of [false, true]) {
        for (let cut = 0; cut < wires[1]!.length; cut += 1) {
          arrive([wires[1]!.slice(0, cut)], broken);
          const result = await ended();
          if (result.ok) assert.deepEqual(said(result), whole, `cut off at ${cut}`);
          else assert.deepEqual([result.error.kind, result.error.retryable], ["transport", true], `cut off at ${cut} ${JSON.stringify(result)}`);
        }
      }
    });

    test(`cancelling at any point stops the answer there and closes the connection (${name})`, async () => {
      const answer = told(["Hm"], ["Hel", "lo"]);
      const total = await (async () => { await using server = await serve(sse(answer)); return (await drain(at(server.url))).length; })();
      for (let point = 0; point < total; point += 1) {
        await using server = await serve(sse(answer, "hold"));
        const controller = new AbortController();
        const seen: StreamEvent[] = [];
        for await (const event of at(server.url).stream(ask, controller.signal)) {
          if (seen.length === point) controller.abort();
          seen.push(event);
        }
        const stop = seen.at(-1)!;
        assert.equal(seen.length, Math.min(point + 2, total));
        assert.ok(stop.type === "stop" && (point < total - 1 ? stop.reason === "error" && stop.error.kind === "aborted" : stop.reason === "end"));
        await server.hungUp;
      }
      // Before the first byte as well, and beforehand nothing is sent.
      await using silent = await serve(() => {});
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 50);
      const waited = await collect(at(silent.url).stream(ask, controller.signal));
      assert.ok(!waited.ok && waited.error.kind === "aborted");
      await silent.hungUp;
      await collect(at(silent.url).stream(ask, AbortSignal.abort()));
      assert.equal(silent.seen.length, 1);
    });

    test(`signs of life keep a stream alive, silence does not (${name})`, async () => {
      const lines = told([], ["x"]).map((event) => `data: ${JSON.stringify(event)}\n\n`);
      const trickle = (line: string): Answer => (response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        let count = 0;
        const timer = setInterval(() => {
          count += 1;
          if (count < 10) return void response.write(line);
          clearInterval(timer);
          response.end(lines.join(""));
        }, 40);
      };
      const patient = async (line: string) => {
        await using server = await serve(trickle(line));
        return await collect(respond(at(server.url, { patience: { firstByteMs: 200, gapMs: 200 } }), ask, once));
      };
      for (const line of [": still thinking\n\n", ...(name === "openai-responses" ? ['event: keepalive\ndata: {"type":"keepalive","sequence_number":3}\n\n'] : [])]) assert.ok((await patient(line)).ok, line);
      const silent = await patient("");
      assert.ok(!silent.ok && silent.error.kind === "timeout");
    });

    test(`a response that never ends is broken off (${name})`, async () => {
      const line = `data: ${JSON.stringify(told([], ["x".repeat(1_000)]).at(-2))}\n\n`.repeat(50);
      await using server = await serve((response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        const pump = () => { while (!response.destroyed && response.write(line)); };
        response.on("drain", pump);
        pump();
      });
      const result = await collect(respond(at(server.url), { ...ask, maxOutput: 100 }, once));
      assert.ok(!result.ok && result.error.kind === "timeout");
      await server.hungUp;
    });
  });
}

test("a model that thinks in silence has the time that its vendor gives it", { timeout: 60_000 }, async () => {
  // Google closes a stream after 20 minutes and asks its clients not to give up before that. OpenAI says that the answer has
  // begun and then nothing, until the model has thought. Here a minute takes 100 ms.
  const FASTER = 600;
  const hasty: Time = { ...systemTime, monotonic: () => systemTime.monotonic() * FASTER, after: (ms, task) => systemTime.after(ms / FASTER, task) };
  const [gemini, responses] = PROTOCOLS as [Protocol, Protocol];
  for (const [{ name, model, told }, saidBefore, limit] of [[gemini, 0, 20], [responses, 1, 10]] as const) {
    const answered = async (minutes: number, timeouts?: ModelConfig["timeouts"]) => {
      const lines = told([], ["x"]).map((event) => `data: ${JSON.stringify(event)}\n\n`);
      await using server = await serve((response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        for (const line of lines.slice(0, saidBefore)) response.write(line);
        setTimeout(() => response.end(lines.slice(saidBefore).join("")), minutes * 100);
      });
      const provider = createProvider({ provider: name, model, base_url: server.url, api_key_env: "THE_KEY", ...(timeouts && { timeouts }) }, { env: { THE_KEY: KEY }, time: hasty });
      const result = await collect(respond(provider, ask, once));
      return result.ok ? "answer" : result.error.kind;
    };
    assert.deepEqual([await answered(limit * 0.6), await answered(limit * 1.8)], ["answer", "timeout"], name);
    assert.equal(await answered(limit * 0.6, { first_byte_s: 120, gap_s: 120 }), "timeout", "the configuration wins");
  }
});
