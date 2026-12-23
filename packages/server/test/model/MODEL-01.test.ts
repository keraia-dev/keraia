// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { calm, failure, startModels, until } from "./support.ts";
import { PROTOCOLS, answer, enveloped, reset, sse, vendor } from "./wire.ts";

const CALL = { id: "t1", name: "read", json: '{"source":"a"}' };
const tools = [{ name: "read", description: "Read", parameters: { type: "object", properties: { source: { type: "string" } }, required: ["source"], additionalProperties: false } }];
const request = { system: "You write.", messages: [{ role: "user" as const, text: "Go" }], tools };

for (const protocol of [...PROTOCOLS, enveloped]) {
  // The protocols end with an event of their own. Everything the answer says may have arrived before it.
  const cut = protocol.events({ text: "The effect was not", calls: [CALL], stop: protocol.words.calls });
  const whole = answer(protocol, { text: "significant", stop: protocol.words.end });

  test(`MODEL-01 a stream cut after any event is an error, and nothing of it is in the next attempt (${protocol.name})`, calm, async () => {
    const cases = cut.flatMap((_, count) => [sse(cut.slice(0, count)), reset(cut.slice(0, count))]);
    const provider = await vendor(...cases.flatMap((broken) => [broken, whole]));
    const server = await startModels({ configs: { main: protocol.config(provider.url) } });
    for (const [index] of cases.entries()) {
      const what = `after ${index >> 1} events by ${index % 2 === 0 ? "a close" : "a reset"}`;
      const { call, outcome } = await server.pass(server.call("main", { request }));
      assert.ok(outcome.ok, what);
      assert.deepEqual([outcome.response.attempt, outcome.response.text, outcome.response.toolCalls], [2, "significant", []], what);
      const ends = server.recorded("model.responded").filter(({ data }) => data.call === call).map(({ data }) => (data.outcome === "ok" ? data.stop : data.error));
      assert.deepEqual(ends, ["transport", "end"], what);
    }
    assert.equal(provider.seen.length, 2 * cases.length);
  });

  test(`MODEL-01 cancelled after any event it is aborted and not asked for again (${protocol.name})`, calm, async () => {
    const provider = await vendor(...cut.slice(0, -1).map((_, index) => sse(cut.slice(0, index + 1), "hold")));
    const server = await startModels({ configs: { main: protocol.config(provider.url) } });
    for (let count = 1; count < cut.length; count += 1) {
      const controller = new AbortController();
      const call = server.call("main", { request, signal: controller.signal });
      await until("the request", () => provider.seen.length === count);
      await until("its answer", () => server.recorded("model.requested").length === count);
      controller.abort();
      const { outcome } = await server.pass(call);
      assert.deepEqual([failure(outcome).kind, outcome.ok || outcome.attempt], ["aborted", 1], `after ${count} events`);
    }
    assert.deepEqual(server.recorded("model.responded").map(({ data }) => data.outcome === "error" && data.error), Array(cut.length - 1).fill("aborted"));
    assert.equal(provider.seen.length, cut.length - 1);
  });
}
