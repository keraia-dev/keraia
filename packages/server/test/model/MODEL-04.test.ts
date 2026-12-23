// SPDX-License-Identifier: AGPL-3.0-only

// What the session does after a refusal, the pause and the new epoch, is for RUN. Here is what it can rely on.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolSpec } from "@keraia/providers";
import { calm, startModels } from "./support.ts";
import { type Answer, PROTOCOLS, answer, vendor } from "./wire.ts";

const MARKER = "the forbidden subject";
const write: ToolSpec = { name: "write_section", description: "Write", parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false } };
const request = (text: string) => ({ system: "You write.", messages: [{ role: "user" as const, text }], tools: [write] });

for (const protocol of PROTOCOLS) {
  test(`MODEL-04 a refusal takes back the calls before it, and nobody asks again or asks another model (${protocol.name})`, calm, async () => {
    const calls = [{ id: "t1", name: "write_section", json: '{"text":"complete"}' }];
    const refusing: Answer = (response, seen) => answer(protocol, { text: "Of course", calls, stop: JSON.stringify(seen.body).includes(MARKER) ? protocol.words.refusal : protocol.words.calls })(response, seen);
    const [provider, other] = [await vendor(refusing), await vendor(refusing)];
    const server = await startModels({ configs: { main: protocol.config(provider.url), other: protocol.config(other.url) } });

    for (const _ of [1, 2]) {
      const { outcome } = await server.pass(server.call("main", { request: request(`Write about ${MARKER}`) }));
      assert.ok(outcome.ok);
      assert.deepEqual([outcome.response.stop, outcome.response.attempt, outcome.response.toolCalls, outcome.response.discarded], ["refusal", 1, [], [{ id: "t1", name: "write_section", reason: "refused" }]]);
    }
    assert.deepEqual([provider.seen.length, other.seen.length], [2, 0]);

    // Nothing here remembers it: the next request is what its caller has written, no more.
    const { outcome } = await server.pass(server.call("main", { request: request("Write about something else") }));
    assert.deepEqual(outcome.ok && [outcome.response.stop, outcome.response.toolCalls.length], ["tool_use", 1]);
    const { body } = provider.seen.at(-1)!;
    assert.ok(!JSON.stringify(body).includes(MARKER) && !JSON.stringify(body).includes("Of course"));
    assert.deepEqual(server.recorded("model.responded").map(({ data }) => data.outcome === "ok" && data.stop), ["refusal", "refusal", "tool_use"]);
  });
}
