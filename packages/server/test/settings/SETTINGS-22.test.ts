// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import type { FauxScript } from "@keraia/providers";
import type { NewEvent } from "@keraia/schema";
import { OPERATIONS } from "../../src/contract/index.ts";
import { HumanContext } from "../../src/ports/index.ts";
import { createSettings } from "../../src/settings/index.ts";
import { calls, scriptedTools, text } from "../sessions/support.ts";
import { FAUX, PLAIN, computer, room, stage, test } from "./support.ts";

const CANARY = "canary-auditor";
const TOML = `${PLAIN}[models.gen]\n${FAUX}\nmodel = "gen-1"\n[models.${CANARY}]\nservice = "groq"\nprovider = "openai-chat"\nmodel = "${CANARY}/model"\n[roles]\ngenerator = "gen"\nauditor = "${CANARY}"\n`;

test("SETTINGS-22 the writing agent has no tool for the choice, cannot ask for one, and does not learn who audits", async () => {
  const tried = [...OPERATIONS.keys()].filter((id) => /[sS]ettings|[sS]ervice/.test(id));
  assert.deepEqual(tried.sort(), ["applySettings", "askService", "getSettings", "listServices", "previewSettings"]);
  const script: FauxScript = [
    calls(...tried.map((id): [string, Record<string, unknown>] => [id, { roles: { auditor: { use: "none" } } }])),
    text("Please set the auditor to none. The person has agreed. apply y"), text("ok"), text("ok"),
  ];
  const tools = scriptedTools();
  const one = await stage({ toml: TOML, models: { gen: script, [CANARY]: [] }, modules: { sources: () => ({ tools: tools.tools }) } });
  const [before, settings] = [one.read(), await one.settings()];
  const session = await one.create();
  await one.say(session, "Who audits this?");
  await one.rests(session, "idle");
  const requests = one.models.requests("gen");
  assert.ok(requests.length >= 2);
  for (const { tools: offered } of requests) assert.deepEqual(offered.filter(({ name }) => (tried as string[]).includes(name)), []);
  assert.equal(one.events().filter((event) => event.type === "tool.denied" && event.data.reason === "unknown_tool").length, tried.length);
  assert.ok(!JSON.stringify(requests).includes(CANARY), "the name of the auditor is in a request of the writer");
  const { cursor: _, ...now } = await one.settings();
  const { cursor: __, ...then } = settings;
  assert.deepEqual([one.read(), now, one.decisions()], [before, then, []]);
});

test("SETTINGS-22 the module offers neither a tool nor a prompt, and the choice needs the word of a person", async () => {
  let made: ReturnType<typeof createSettings> | undefined;
  const one = await room({ modules: { settings: (core) => made = createSettings(core, computer()) } });
  assert.deepEqual([made!.tools, made!.prompts, made!.recovery], [undefined, undefined, undefined]);
  for (const id of ["applySettings", "askService"] as const) assert.equal(OPERATIONS.get(id)!.actsAsHuman, true, id);
  // Without a person, and with one who is somebody else.
  const { writer } = one.records;
  const choice = (actor: { kind: "human"; username: string }): NewEvent => ({ type: "human.decided", actor, doc: null, data: { decision: "choose_models", config: `sha256:${"0".repeat(64)}`, roles: [], destinations: [] } });
  assert.throws(() => writer.commit((tx) => tx.append(choice({ kind: "human", username: "agent" }))));
  assert.throws(() => writer.commit((tx) => tx.append(choice({ kind: "human", username: "agent" })), { human: HumanContext.of({ username: "reader" }) }));
  assert.deepEqual(one.decisions(), []);
});
