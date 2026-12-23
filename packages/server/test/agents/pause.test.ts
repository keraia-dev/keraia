// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { calm, failure, startModels } from "../model/support.ts";
import { anthropic, answer, json, vendor } from "../model/wire.ts";

test("a colleague hears at once that its provider asks for a long pause, because the writer waits behind it", calm, async () => {
  const good = answer(anthropic, { text: "Done", stop: "end_turn" });
  const provider = await vendor(json(429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } }, { "retry-after": "3600" }), good);
  const server = await startModels({ configs: { main: anthropic.config(provider.url) } });
  assert.equal(failure((await server.call("main", { role: "colleague" })).outcome).kind, "rate_limited");
  assert.equal(provider.seen.length, 1);
  // Nobody asks again for it, and nobody waits.
  assert.equal(failure((await server.call("main", { role: "colleague" })).outcome).kind, "rate_limited");
  assert.deepEqual([provider.seen.length, server.seams.clock.monotonic()], [1, 0]);
  // A person who asks the writer to go on may try.
  assert.ok((await server.call("main", { role: "generator" })).outcome.ok);
  assert.ok((await server.call("main", { role: "colleague" })).outcome.ok, "and an answer shows that the pause is over");
});
