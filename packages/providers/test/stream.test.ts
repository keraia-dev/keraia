// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type FauxOptions, type FauxScript, type FauxTurn, type ModelRequest, type Provider, type ResponseEvent, type StreamEvent, collect, faux, respond } from "../src/index.ts";
import { retryAfter } from "../src/failure.ts";
import { DEFAULT_RETRY, retryDelay } from "../src/retry.ts";

const ask: ModelRequest = { system: "s", messages: [{ role: "user", text: "q" }] };
const usage = (input: number, output: number) => ({ input, output, cacheRead: 0, cacheWrite: 0 });
const fast = { retry: { baseMs: 1, maxMs: 2 } };
const read = { name: "read", description: "Read", parameters: { type: "object", properties: { source: { type: "string" } }, required: ["source"], additionalProperties: false } };

async function all<T>(events: AsyncIterable<T>): Promise<T[]> {
  const seen: T[] = [];
  for await (const event of events) seen.push(event);
  return seen;
}
const withTool: ModelRequest = { ...ask, tools: [read] };
const once = (turn: FauxTurn, options?: FauxOptions, request = ask, signal?: AbortSignal) => all(faux([turn], options).stream(request, signal));
const stopOf = (events: readonly (StreamEvent | ResponseEvent)[]) => {
  const stops = events.filter((event) => event.type === "stop");
  assert.equal(stops.length, 1);
  assert.equal(events.at(-1), stops[0]);
  return stops[0]!;
};

describe("one attempt", () => {
  test("ends with exactly one stop, the last event, however the response ends", async () => {
    const turns: [FauxTurn, string][] = [
      [{ steps: [{ text: "hi" }] }, "end"], [{ steps: [{ text: "h" }], stop: "length" }, "length"], [{ steps: [], stop: "refusal" }, "refusal"],
      [{ steps: [{ call: "read", arguments: { source: "s:abcde" } }] }, "tool_use"],
      [{ steps: [{ text: "h" }, "cut"] }, "error"], [{ steps: ["cut"] }, "error"], [{ steps: [{ text: "h" }, { fail: "server_error", status: 500 }] }, "error"], [{ steps: ["hang"] }, "error"],
    ];
    for (const [turn, reason] of turns) assert.equal(stopOf(await once(turn, { patience: { gapMs: 20 } }, withTool)).reason, reason, JSON.stringify(turn));
  });

  test("a stream that breaks in the middle is an error, not a short answer", async () => {
    const stop = stopOf(await once({ steps: [{ text: "The effect is not" }, "cut"] }));
    assert.ok(stop.reason === "error" && stop.error.kind === "transport" && stop.error.retryable);
    const result = await collect(respond(faux([{ steps: [{ text: "The effect is not" }, "cut"] }]), ask, { retry: { maxRetries: 0 } }));
    assert.equal(result.ok, false);
  });

  test("silence is a timeout", async () => {
    const stop = stopOf(await once({ steps: [{ text: "x" }, "hang"] }, { patience: { gapMs: 20 } }));
    assert.ok(stop.reason === "error" && stop.error.kind === "timeout");
  });

  test("a call is delivered only from a complete response that ended to call tools", async () => {
    const call = { call: "read", arguments: { source: "s:abcde" }, id: "c1" };
    const calls = (events: StreamEvent[]) => events.flatMap((event) => (event.type === "tool_call" || event.type === "tool_call_discarded" ? [event] : []));
    const once = (turn: FauxTurn) => all(faux([turn]).stream(withTool));
    assert.deepEqual(calls(await once({ steps: [call] })), [{ type: "tool_call", call: { id: "c1", name: "read", arguments: { source: "s:abcde" } } }]);
    assert.deepEqual(calls(await once({ steps: [call], stop: "length" })), [{ type: "tool_call_discarded", call: { id: "c1", name: "read", reason: "truncated" } }]);
    assert.deepEqual(calls(await once({ steps: [call], stop: "refusal" })), [{ type: "tool_call_discarded", call: { id: "c1", name: "read", reason: "refused" } }]);
    assert.deepEqual(calls(await once({ steps: [{ call: "read", json: '{"source":"s:ab', id: "c1" }] })), [{ type: "tool_call_discarded", call: { id: "c1", name: "read", reason: "invalid_json" } }]);
    assert.deepEqual(calls(await once({ steps: [call, "cut"] })), []);
  });

  test("arguments that say one thing twice are no arguments", async () => {
    const delivered = async (json: string) => (await all(faux([{ steps: [{ call: "read", json }] }]).stream(withTool))).some(({ type }) => type === "tool_call");
    for (const json of ['{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '{"x":[{"b":{"a":1, "a" : 1}}]}', '{"a":{"b":1},"a":{}}']) assert.equal(await delivered(json), false, json);
    // The same key in two objects, the same word as a value, and keys that only look alike.
    for (const json of ['{"a":{"a":1},"b":{"a":2}}', '[{"a":1},{"a":1}]', '{"a":"a","b":"a\\":","c":["a","a"]}', '{"a":1,"a ":2,"a\\\\":3,"":4}', '{"x":"{\\"a\\":1,\\"a\\":2}"}']) assert.equal(await delivered(json), true, json);
  });

  test("the answering model comes from the response, and is unknown when the response is silent", async () => {
    const meta = async (model: string | null | undefined) => (await once({ steps: [{ text: "x" }], ...(model !== undefined && { model }) }, { model: "claude-opus-5-6" })).find((event) => event.type === "response_meta");
    assert.deepEqual(await meta(undefined), { type: "response_meta", model: "claude-opus-5-6", family: "anthropic/claude", responseId: "faux-1" });
    assert.deepEqual(await meta("gpt-6-luna"), { type: "response_meta", model: "gpt-6-luna", family: "openai/gpt", responseId: "faux-1" });
    assert.deepEqual(await meta(null), { type: "response_meta", model: "unknown", family: "unknown", responseId: "faux-1" });
  });

  test("a call of a tool that nobody offered is no answer", async () => {
    for (const request of [ask, { ...withTool, toolChoice: "none" as const }]) {
      const events = await all(faux([{ steps: [{ text: "Let me look" }, { call: "Bash", arguments: { command: "id" } }] }]).stream(request));
      const stop = stopOf(events);
      assert.ok(stop.reason === "error" && stop.error.kind === "malformed_output" && stop.raw?.includes("Bash"));
      assert.ok(!events.some(({ type }) => type.startsWith("tool_call")));
    }
  });

  test("a response that ended to call a tool and holds no call is no answer either", async () => {
    const lost = stopOf(await once({ steps: [{ text: "Let me look" }], stop: "tool_use" }, {}, withTool));
    assert.ok(lost.reason === "error" && lost.error.kind === "malformed_output" && lost.raw?.includes("Let me look"));
    // A call that must not run is one the caller can answer.
    assert.equal(stopOf(await once({ steps: [{ call: "read", json: '{"sou' }] }, {}, withTool)).reason, "tool_use");
  });

  test("a request the model cannot serve is refused before anything is sent", async () => {
    const provider = faux([], { capabilities: { tools: false, structured_output: "none", context_window: 32_000 } });
    for (const request of [withTool, { ...ask, temperature: 0 }, { ...withTool, output: { name: "x", schema: read.parameters } }, { ...ask, messages: [{ role: "user" as const, text: "word ".repeat(32_001) }] }]) {
      const stop = stopOf(await all(provider.stream(request)));
      assert.ok(stop.reason === "error" && stop.error.kind === "invalid_request" && !stop.error.retryable);
    }
    assert.equal(provider.requests.length, 0);
  });
});

describe("cancellation", () => {
  test("stops a silent stream at once and reports aborted", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const started = performance.now();
    const stop = stopOf(await once({ steps: [{ text: "x" }, "hang"] }, {}, ask, controller.signal));
    assert.ok(stop.reason === "error" && stop.error.kind === "aborted" && !stop.error.retryable);
    assert.ok(performance.now() - started < 1_000);
  });

  test("a stream cancelled while the consumer is busy with an event stops at once as well", async () => {
    const controller = new AbortController();
    const started = performance.now();
    const seen: StreamEvent[] = [];
    for await (const event of faux([{ steps: [{ text: "x" }, "hang"] }], { patience: { gapMs: 5_000 } }).stream(ask, controller.signal)) {
      seen.push(event);
      if (event.type === "text_delta") controller.abort();
    }
    const stop = stopOf(seen);
    assert.ok(stop.reason === "error" && stop.error.kind === "aborted");
    assert.ok(performance.now() - started < 1_000);
  });

  test("the end of an attempt is reported before its provider has tidied up", async () => {
    let tidied = false;
    const slow: Provider = { ...faux([]), async *stream() {
      try {
        yield { type: "stop", reason: "error", error: { kind: "aborted", detail: "", retryable: false } };
      } finally {
        await new Promise((resolve) => setTimeout(resolve, 300));
        tidied = true;
      }
    } };
    for await (const event of respond(slow, ask)) if (event.type === "stop") assert.equal(tidied, false);
    assert.equal(tidied, true);
  });

  test("a request cancelled beforehand is never sent", async () => {
    const provider = faux([{ steps: [{ text: "x" }] }]);
    const events = await all(respond(provider, ask, { signal: AbortSignal.abort() }));
    assert.deepEqual(events.map((event) => event.type), ["attempt", "stop"]);
    assert.equal(provider.requests.length, 0);
  });

  test("a cancelled pause sends nothing more", async () => {
    const provider = faux([{ steps: [{ fail: "rate_limited", retryAfterMs: 60_000 }] }, { steps: [{ text: "x" }] }]);
    const controller = new AbortController();
    const seen: ResponseEvent[] = [];
    for await (const event of respond(provider, ask, { signal: controller.signal })) {
      seen.push(event);
      if (event.type === "stop" && event.retryInMs !== undefined) setTimeout(() => controller.abort(), 5);
    }
    const last = seen.at(-1)!;
    assert.ok(last.type === "stop" && last.reason === "error" && last.error.kind === "aborted" && last.retryInMs === undefined);
    assert.equal(provider.requests.length, 1);
  });

  test("a consumer that walks away closes the stream", async () => {
    const provider = faux([{ steps: [{ text: "x" }, "hang"] }]);
    for await (const event of provider.stream(ask)) if (event.type === "text_delta") break;
  });
});

describe("retries", () => {
  const failing = (count: number, turn: FauxTurn): FauxScript => [...Array.from({ length: count }, () => turn), { steps: [{ text: "ok" }, { usage: usage(10, 1) }] }];

  test("transport errors, rate limits and server errors are retried at most four times", async () => {
    for (const fail of ["rate_limited", "server_error", "transport", "timeout"] as const) {
      const recovering = await collect(respond(faux(failing(4, { steps: [{ fail }] })), ask, fast));
      assert.ok(recovering.ok && recovering.response.attempt === 5, fail);
      const provider = faux(failing(5, { steps: [{ fail }] }));
      const exhausted = await collect(respond(provider, ask, fast));
      assert.ok(!exhausted.ok && exhausted.error.kind === fail && exhausted.attempt === 5, fail);
      assert.equal(provider.requests.length, 5);
    }
  });

  test("authorization, quota, policy, bad requests and isolation failures are not retried", async () => {
    for (const fail of ["auth", "quota", "content_policy", "invalid_request", "malformed_output", "not_isolated", "aborted"] as const) {
      const provider = faux(failing(1, { steps: [{ fail }] }));
      const result = await collect(respond(provider, ask, fast));
      assert.ok(!result.ok && result.error.kind === fail && result.attempt === 1, fail);
      assert.equal(provider.requests.length, 1, fail);
    }
  });

  test("every attempt is announced before it is sent and closed by its own stop", async () => {
    const provider = faux(failing(2, { steps: [{ text: "half" }, { fail: "server_error", status: 503 }] }));
    const seen: string[] = [];
    for await (const event of respond(provider, ask, { ...fast, firstAttempt: 7 })) {
      if (event.type === "attempt") seen.push(`attempt ${event.attempt} after ${provider.requests.length} requests`);
      if (event.type === "stop") seen.push(`stop ${event.reason}${event.retryInMs === undefined ? "" : " again"}`);
    }
    assert.deepEqual(seen, ["attempt 7 after 0 requests", "stop error again", "attempt 8 after 1 requests", "stop error again", "attempt 9 after 2 requests", "stop end"]);
  });

  test("nothing of a failed attempt gets into the response, but its tokens are counted", async () => {
    const provider = faux([{ steps: [{ text: "wrong half" }, { usage: usage(100, 7) }, { fail: "transport" }] }, { steps: [{ text: "right" }, { usage: usage(100, 3) }] }]);
    const result = await collect(respond(provider, ask, fast));
    assert.ok(result.ok);
    assert.equal(result.response.text, "right");
    assert.deepEqual([result.usage, result.spent], [usage(100, 3), usage(200, 10)]);
  });

  test("usage nobody reported is absent, not zero", async () => {
    const result = await collect(respond(faux([{ steps: [{ text: "x" }] }]), ask));
    assert.equal(result.usage, undefined);
  });

  test("a usage report that is no report is absent as well", async () => {
    const good = usage(10, 1);
    for (const bad of [{}, usage(0, 0), { ...good, input: Number.NaN }, { ...good, output: "7" }, { ...good, output: -1 }, { ...good, cacheRead: 2.5 }, { ...good, input: 1e300 }, null]) {
      const only = await collect(respond(faux([{ steps: [{ usage: bad as typeof good }] }]), ask));
      assert.deepEqual([only.usage, only.spent], [undefined, usage(0, 0)], JSON.stringify(bad));
      const after = await collect(respond(faux([{ steps: [{ usage: good }, { usage: bad as typeof good }] }]), ask));
      assert.deepEqual([after.usage, after.spent], [good, good]);
    }
  });

  test("property: the pause grows, has jitter, and is never shorter than the provider asked", () => {
    const failure = { kind: "rate_limited", detail: "", retryable: true } as const;
    for (const random of [() => 0, () => 0.5, () => 0.999]) {
      for (let retries = 0; retries < 10; retries += 1) {
        const plain = retryDelay(failure, retries, DEFAULT_RETRY, random)!;
        const cap = Math.min(DEFAULT_RETRY.maxMs, DEFAULT_RETRY.baseMs * 2 ** retries);
        assert.ok(plain >= cap / 2 && plain <= cap);
        for (const retryAfterMs of [1, 1_500, 90_000]) assert.ok(retryDelay({ ...failure, retryAfterMs }, retries, DEFAULT_RETRY, random)! >= retryAfterMs);
      }
    }
    assert.notEqual(retryDelay(failure, 3, DEFAULT_RETRY, () => 0), retryDelay(failure, 3, DEFAULT_RETRY, () => 1));
    assert.equal(retryDelay({ ...failure, retryAfterMs: DEFAULT_RETRY.maxRetryAfterMs + 1 }, 0, DEFAULT_RETRY, Math.random), undefined);
  });

  test("retry-after is read in milliseconds, seconds and as a date", () => {
    const now = Date.parse("2026-12-23T00:00:00Z");
    const parse = (headers: Record<string, string>) => retryAfter(new Headers(headers), now);
    assert.deepEqual([
      parse({ "retry-after-ms": "250", "retry-after": "9" }), parse({ "retry-after": "2" }), parse({ "retry-after": "1.5" }),
      parse({ "retry-after": "Wed, 23 Dec 2026 00:00:30 GMT" }), parse({ "retry-after": "Tue, 22 Dec 2026 00:00:00 GMT" }), parse({ "retry-after": "soon" }), parse({}),
      // What `Date.parse` makes of these is a year.
      parse({ "retry-after": "-1" }), parse({ "retry-after": "12 parsecs" }), parse({ "retry-after": "2030" }),
    ], [250, 2_000, 1_500, 30_000, 0, undefined, undefined, undefined, undefined, 2_030_000]);
    // The ledger holds whole numbers, and JSON has no infinity.
    for (const name of ["retry-after", "retry-after-ms"]) assert.equal(parse({ [name]: "9".repeat(400) }), Number.MAX_SAFE_INTEGER);
  });
});
