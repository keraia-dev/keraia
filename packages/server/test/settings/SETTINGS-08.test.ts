// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import type { EventData, LedgerEvent } from "@keraia/schema";
import { StepControl } from "../support/steps.ts";
import { FAUX, PLAIN, stage, test } from "./support.ts";

const TWO = `${PLAIN}[models.a]\n${FAUX}\nmodel = "a-1"\n[models.b]\n${FAUX}\nmodel = "b-1"\n[roles]\ngenerator = "a"\nauditor = "a"\n`;
const TO_B = { generator: { use: "entry", entry: "b" }, auditor: { use: "entry", entry: "b" } } as const;
const says = (words: string) => [{ steps: [{ text: words }] }, { steps: [{ text: words }] }, { steps: [{ text: words }] }];
const started = (events: LedgerEvent[]) => events.find((event): event is LedgerEvent<"session.started"> => event.type === "session.started")!;
const modelsIn = ({ roles }: EventData<"session.started">) => [roles.generator, roles.auditor].map((binding) => (binding.method === "llm" ? binding.model : binding.method));

test("SETTINGS-08 a session that has opened its models before a choice and is recorded after it begins with the new ones", async () => {
  const steps = new StepControl();
  let openings = 0;
  const one = await stage({ toml: TWO, models: { a: says("a"), b: says("b") }, opening: async () => { openings += 1; await steps.reach("opened"); } });
  const held = steps.hold("opened");
  const creating = one.create();
  await held.reached;
  await one.choose(TO_B);
  held.release();
  const session = await creating;
  const { data } = started(one.events());
  assert.deepEqual([modelsIn(data), openings], [["b-1", "b-1"], 2]);
  const recorded = one.events().findLast((event): event is LedgerEvent<"config.recorded"> => event.type === "config.recorded")!;
  assert.equal(data.config, recorded.data.hash);
  assert.deepEqual([recorded.data.config.roles.generator, recorded.data.config.roles.auditor], ["b", "b"]);
  await one.say(session, "Go.");
  await one.rests(session, "idle");
  assert.deepEqual([one.models.requests("a").length, one.models.requests("b").length > 0], [0, true]);
});

test("SETTINGS-08 a session recorded before the choice has all its models from before", async () => {
  const one = await stage({ toml: TWO, models: { a: says("a"), b: says("b") } });
  const shown = await one.shown(TO_B);
  const session = await one.create();
  (await one.apply(shown, TO_B)).ok();
  const { data } = started(one.events());
  assert.deepEqual(modelsIn(data), ["a-1", "a-1"]);
  await one.say(session, "Go.");
  await one.rests(session, "idle");
  assert.deepEqual([one.models.requests("a").length > 0, one.models.requests("b").length], [true, 0]);
});
