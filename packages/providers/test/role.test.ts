// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { OneOf, Strict, SupportIssue, Text } from "@keraia/schema";
import { FAILURE_REASON, type FauxOptions, type FauxScript, type ResponseEvent, callRole, faux } from "../src/index.ts";

const Verdict = Strict({ verdict: OneOf("supported", "not_supported"), issue: SupportIssue, anchor: Text });
const good = { verdict: "not_supported", issue: "number", anchor: "n = 12" };
const fast = { baseMs: 1, maxMs: 2 };
const json = (value: unknown) => ({ steps: [{ text: JSON.stringify(value) }] });

async function run(script: FauxScript, options: FauxOptions = {}) {
  const provider = faux(script, options);
  const events: ResponseEvent[] = [];
  const result = await callRole({ provider, system: "You audit.", prompt: "Claim and fragments", output: { name: "verdict", schema: Verdict }, retry: fast, observe: (event) => { events.push(event); } });
  return { provider, events, result };
}

describe("a role call", () => {
  test("gives a value only when the whole answer matches the whole schema", async () => {
    const { result, provider } = await run([json(good)]);
    assert.ok(result.ok);
    assert.deepEqual(result.value, good);
    assert.deepEqual([result.model, result.family, result.attempts], ["faux-1", "unknown", 1]);
    assert.equal(provider.requests[0]!.tools.length, 0);

    const bad: FauxScript[number][] = [
      { steps: [{ text: "supported" }] }, { steps: [{ text: "I'm sorry, but I can't help with that." }] }, { steps: [{ text: `${JSON.stringify(good)} I hope this helps` }] }, { steps: [{ text: JSON.stringify(good).slice(0, -1) }] },
      json({ ...good, verdict: "maybe" }), json({ ...good, extra: 1 }), json({ verdict: "supported" }), json({ ...good, anchor: "" }), json([good]), json(null), { steps: [] },
      { ...json(good), stop: "length" }, { steps: [{ fail: "malformed_output", detail: "schema enforcement failed" }] },
    ];
    for (const turn of bad) {
      const { result: failed } = await run([turn, turn, turn]);
      assert.ok(!failed.ok && failed.failure.kind === "malformed_output", JSON.stringify(turn));
    }
  });

  test("asks again at most twice after a malformed answer", async () => {
    const { result, provider } = await run([json({}), json({}), json(good)]);
    assert.ok(result.ok && result.attempts === 3);
    assert.match(JSON.stringify(provider.requests[1]!.messages), /earlier answer was not accepted/);

    const failed = await run([json({}), json({}), json({}), json(good)]);
    assert.ok(!failed.result.ok && failed.result.failure.kind === "malformed_output");
    assert.equal(failed.provider.requests.length, 3);
  });

  test("a refusal is final and is not retried", async () => {
    const { result, provider } = await run([{ steps: [], stop: "refusal" }, json(good)]);
    assert.ok(!result.ok && result.failure.kind === "provider_refusal");
    assert.equal(provider.requests.length, 1);
  });

  test("an answer of another model is a failure, whatever it says", async () => {
    for (const model of ["claude-opus-4-8", "claude-opus-5-6-mini", null]) {
      const { result, provider } = await run([{ ...json(good), model }, json(good)], { model: "claude-opus-5-6" });
      assert.ok(!result.ok && result.failure.kind === "model_mismatch", String(model));
      assert.equal(result.model, model ?? "unknown");
      assert.equal(provider.requests.length, 1);
    }
    const snapshot = await run([{ ...json(good), model: "claude-opus-5-6-20261101" }], { model: "claude-opus-5-6" });
    assert.ok(snapshot.result.ok && snapshot.result.model === "claude-opus-5-6-20261101");
    const refusal = await run([{ steps: [], stop: "refusal", model: "claude-opus-4-8" }], { model: "claude-opus-5-6" });
    assert.ok(!refusal.result.ok && refusal.result.failure.kind === "model_mismatch");
  });

  test("a provider that does not answer is an outage with its cause", async () => {
    for (const fail of ["auth", "quota", "transport", "not_isolated"] as const) {
      const { result } = await run(Array.from({ length: 5 }, () => ({ steps: [{ fail }] })));
      assert.ok(!result.ok && result.failure.kind === "outage" && result.failure.error.kind === fail);
    }
    const controller = new AbortController();
    controller.abort();
    const provider = faux([json(good)]);
    const cancelled = await callRole({ provider, system: "s", prompt: "p", output: { name: "verdict", schema: Verdict }, signal: controller.signal });
    assert.ok(!cancelled.ok && cancelled.failure.kind === "outage" && cancelled.failure.error.kind === "aborted");
    assert.equal(provider.requests.length, 0);
  });

  test("numbers its attempts across both kinds of retry and shows each to the ledger before it is sent", async () => {
    const usage = { input: 5, output: 1, cacheRead: 0, cacheWrite: 0 };
    const { result, events } = await run([{ steps: [{ usage }, { fail: "server_error" }] }, { steps: [{ text: "{}" }, { usage }] }, { steps: [{ fail: "transport" }] }, { steps: [{ text: JSON.stringify(good) }, { usage }] }]);
    assert.ok(result.ok);
    assert.deepEqual(events.flatMap((event) => (event.type === "attempt" ? [event.attempt] : [])), [1, 2, 3, 4]);
    assert.equal(events.filter((event) => event.type === "stop").length, 4);
    assert.equal(result.attempts, 4);
    assert.deepEqual(result.usage, { input: 15, output: 3, cacheRead: 0, cacheWrite: 0 });
  });

  test("every failure has the reason a check records", () => {
    assert.deepEqual(FAILURE_REASON, { malformed_output: "malformed_output", provider_refusal: "provider_refusal", model_mismatch: "model_mismatch", outage: "provider_error" });
  });
});

describe("structured output follows the capabilities of the model", () => {
  test("its own mode, else one forced tool, else JSON in the text", async () => {
    const own = await run([json(good)]);
    assert.equal(own.provider.requests[0]!.output?.name, "verdict");

    const forced = await run([{ steps: [{ text: "Let me see" }, { call: "verdict", arguments: good }] }], { capabilities: { structured_output: "none", forced_tool_choice: true } });
    assert.ok(forced.result.ok);
    assert.deepEqual(forced.result.value, good);
    assert.deepEqual(forced.provider.requests[0]!.toolChoice, { name: "verdict" });

    for (const text of [JSON.stringify(good), `\`\`\`json\n${JSON.stringify(good, null, 2)}\n\`\`\``]) {
      const prompted = await run([{ steps: [{ text }] }], { capabilities: { structured_output: "none", tools: false } });
      assert.ok(prompted.result.ok, text);
      assert.match(prompted.provider.requests[0]!.system, /JSON Schema.*"not_supported"/s);
    }
  });
});
