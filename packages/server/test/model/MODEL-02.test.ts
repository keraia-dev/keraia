// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolSpec } from "@keraia/providers";
import { calm, startModels } from "./support.ts";
import { PROTOCOLS, answer, enveloped, vendor } from "./wire.ts";

/** Of the tools with an effect. What is left of these calls when they are cut and closed again is valid and means something else. */
const CALLS: Record<string, Record<string, unknown>> = {
  write_section: { section: "results", text: "It is \"significant\" \\alpha", mode: "append" },
  revise: { claim: "c:abcde", action: "retract", reason: "wrong" },
  write_file: { path: "work/a.py", content: "print(1)\n", overwrite: false },
  shell: { command: "rm -r build", timeout_s: 60 },
};
const tools = Object.entries(CALLS).map(([name, args]): ToolSpec => ({
  name, description: name, parameters: {
    type: "object", required: Object.keys(args).slice(0, 2), additionalProperties: false,
    properties: Object.fromEntries(Object.entries(args).map(([key, value]) => [key, { type: typeof value === "number" ? "integer" : typeof value }])),
  },
}));
const request = { system: "You write.", messages: [{ role: "user" as const, text: "Go" }], tools };

for (const protocol of [...PROTOCOLS, enveloped]) {
  test(`MODEL-02 no proper beginning of a call is a call, whatever the answer says of its end (${protocol.name})`, { timeout: 120_000 }, async () => {
    const cases = Object.entries(CALLS).flatMap(([name, args]) => {
      const json = JSON.stringify(args);
      return Array.from({ length: json.length }, (_, at) => json.slice(0, at)).flatMap((cut) => [protocol.words.calls, protocol.words.length].flatMap((stop) =>
        (protocol.name === "anthropic" ? [true, false] : [true]).map((open) => ({ calls: [{ id: "t1", name, json: cut, open }], stop }))));
    });
    const provider = await vendor(...cases.map((said) => answer(protocol, said)));
    const server = await startModels({ configs: { main: protocol.config(provider.url) } });
    for (const said of cases) {
      const { outcome } = await server.pass(server.call("main", { request }));
      const [cut] = said.calls;
      const calls = outcome.ok ? outcome.response.toolCalls : [];
      // Here a call without arguments has no text, and it is whole when its block has ended. A tool that needs arguments refuses it.
      if (cut!.json === "" && !cut!.open && said.stop === protocol.words.calls) assert.deepEqual(calls.map((call) => call.arguments), [{}]);
      else assert.deepEqual(calls, [], JSON.stringify(said));
      // There the calls are a part of the text, and nobody can tell how many it was to have.
      if (protocol === enveloped) assert.equal(outcome.ok ? outcome.response.stop : outcome.error.kind, said.stop === "length" ? "length" : "malformed_output");
      else if (calls.length === 0) {
        assert.ok(outcome.ok);
        assert.deepEqual(outcome.response.discarded.map(({ reason }) => reason), [said.stop === protocol.words.length ? "truncated" : "invalid_json"], JSON.stringify(said));
      }
    }
    assert.equal(provider.seen.length, cases.length);
  });

  test(`MODEL-02 after a cut answer its complete calls do not count either (${protocol.name})`, calm, async () => {
    const calls = Object.entries(CALLS).map(([name, args], index) => ({ id: `t${index}`, name, json: JSON.stringify(args) }));
    const provider = await vendor(answer(protocol, { text: "Now", calls, stop: protocol.words.length }), answer(protocol, { text: "Now", calls, stop: protocol.words.calls }));
    const server = await startModels({ configs: { main: protocol.config(provider.url) } });
    const cut = (await server.pass(server.call("main", { request }))).outcome;
    assert.ok(cut.ok);
    assert.deepEqual([cut.response.stop, cut.response.toolCalls], ["length", []]);
    if (protocol !== enveloped) assert.deepEqual(cut.response.discarded.map(({ id, reason }) => [id, reason]), calls.map(({ id }) => [id, "truncated"]));
    assert.deepEqual(server.recorded("model.responded").map(({ data }) => data.outcome === "ok" && data.stop), ["length"]);
    // The same answer with the other ending is one with four calls.
    const whole = (await server.pass(server.call("main", { request }))).outcome;
    assert.ok(whole.ok);
    assert.deepEqual(whole.response.toolCalls.map(({ name, arguments: args }) => [name, args]), Object.entries(CALLS));
  });

  test(`MODEL-02 a call that says one thing twice has no meaning (${protocol.name})`, calm, async () => {
    const twice = { calls: [{ id: "t1", name: "revise", json: '{"claim":"c:abcde","action":"rephrase","action":"retract"}' }], stop: protocol.words.calls };
    const provider = await vendor(answer(protocol, twice));
    const server = await startModels({ configs: { main: protocol.config(provider.url) } });
    const { outcome } = await server.pass(server.call("main", { request }));
    if (protocol === enveloped) assert.equal(!outcome.ok && outcome.error.kind, "malformed_output");
    else assert.deepEqual(outcome.ok && [outcome.response.toolCalls, outcome.response.discarded.map(({ reason }) => reason)], [[], ["invalid_json"]]);
  });
}
