// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { newProject } from "../support/project.ts";
import { A_KEY, GEMINI, type Room, assertAbsent, computer, room, test } from "./support.ts";

const stateOf = async (one: Room) => {
  const { service } = (await one.client.call("askService", { params: { service: "google" }, body: {} })).ok();
  const { setup } = await one.settings();
  return { said: [service, setup], states: [service.state, setup.entries[0]!.state], problem: setup.problems.find(({ code }) => code === "key_missing") };
};

test("SETTINGS-16 a variable that the server does not have is missing, however it looks, and a restart brings it", async () => {
  const root = newProject();
  const said: unknown[] = [];
  const first = await room({ root });
  await first.choose({ auditor: GEMINI });
  await first.stop();
  for (const [what, value] of [["not set", undefined], ["empty", ""], ["spaces", "   "], ["with a line break", `${A_KEY}\n`]] as const) {
    const world = computer({ env: value === undefined ? {} : { GEMINI_API_KEY: value } });
    const one = await room({ root, world, isUnattended: true });
    const { said: words, states, problem } = await stateOf(one);
    assert.deepEqual(states, ["key_missing", "key_missing"], what);
    assert.deepEqual([problem!.role, problem!.blocks, problem!.setUp!.keyVariable], ["auditor", false, "GEMINI_API_KEY"], what);
    assert.match(problem!.message, /GEMINI_API_KEY.*start Keraia again/);
    assert.deepEqual(world.asked, [], "without a key there is nobody to ask");
    said.push(words, one.seams.log.entries);
    await one.stop();
  }
  const world = computer({ env: { GEMINI_API_KEY: A_KEY } });
  const one = await room({ root, world, isUnattended: true });
  const { said: words, states } = await stateOf(one);
  assert.deepEqual([states, world.asked], [["ready", "ready"], ["google"]]);
  assertAbsent([A_KEY], said, words, one.seams.log.entries, one.events(), one.read());
});
