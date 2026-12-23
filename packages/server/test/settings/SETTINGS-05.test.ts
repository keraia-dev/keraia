// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { cursorOf } from "../../src/ports/index.ts";
import { TestClient } from "../support/client.ts";
import { GEMINI, NOBODY, OPUS, room, test } from "./support.ts";

for (const [what, second] of [["different things", { generator: NOBODY }], ["the same", { generator: OPUS }]] as const) {
  test(`SETTINGS-05 of two clients that approve ${what} at once, one wins and nobody gets the sum`, async () => {
    const one = await room();
    const other = new TestClient(one.socket, cursorOf(one.records.history.head));
    const [mine, theirs] = [await one.shown({ generator: OPUS }), await one.shown(second)];
    // Both have passed every check that can be made before their turn.
    const held = one.seams.steps.hold("command.validated");
    const first = one.apply(mine, { generator: OPUS });
    await held.reached;
    const late = other.call("applySettings", { body: { revision: theirs.revision, consent: theirs.consent!, roles: second } });
    held.release();
    assert.equal((await first).ok().changed, true);
    const refused = (await late).refused("content_changed");
    assert.equal(refused.details!["sha256"], (await one.settings()).revision);
    assert.equal(one.decisions().length, 1);
    assert.equal((await one.settings()).setup.roles.generator.entry, "anthropic");

    const again = await one.shown(second);
    assert.equal(again.changes.length === 0, what === "the same");
    if (what === "the same") {
      assert.equal((await one.apply(again, second)).ok().changed, false);
      assert.equal(one.decisions().length, 1);
    }
  });
}

test("SETTINGS-05 the other client learns of the choice from the stream", async () => {
  const one = await room();
  const stream = await one.client.stream(cursorOf(one.records.history.head));
  await one.choose({ auditor: GEMINI });
  const { data } = await stream.until("ledger", (frame) => frame.data.type === "human.decided");
  assert.equal((data.data as { decision: string }).decision, "choose_models");
  stream.close();
});
