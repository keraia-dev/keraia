// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import type { FauxScript } from "@keraia/providers";
import type { RoleChoices } from "../../src/contract/index.ts";
import { newProject } from "../support/project.ts";
import { FAUX, GEMINI, NOBODY, OPUS, PLAIN, ownAt, stage, test } from "./support.ts";

const MAIN = `${PLAIN}# the first one\n[models.main]\n${FAUX}\nmodel = "main-1"\n[roles]\ngenerator = "main"\n`;
const words = (): FauxScript => Array.from({ length: 6 }, () => ({ steps: [{ text: "ok" }] }));

const CHOICES: Record<string, RoleChoices> = {
  "another writer": { generator: OPUS }, "another auditor": { auditor: GEMINI }, "nobody who writes": { generator: NOBODY }, "all others": { generator: OPUS, extractor: ownAt("https://models.example.org/v1"), checker: GEMINI, auditor: GEMINI },
};
for (const [what, roles] of Object.entries(CHOICES)) {
  test(`SETTINGS-09 a session goes on with its models after a choice of ${what}, and after a restart`, async () => {
    const root = newProject();
    const one = await stage({ root, toml: MAIN, models: { main: words() } });
    const session = await one.create();
    await one.say(session, "One.");
    await one.rests(session, "idle");
    const { sessions } = await one.choose(roles);
    assert.deepEqual(sessions.map((beside) => [beside.session, beside.document, beside.roles]), [[session, "review", Object.keys(roles)]]);
    assert.match(one.read(), /# the first one\n\[models\.main\]\n.*\n.*\nmodel = "main-1"\n/);
    await one.say(session, "Two.");
    await one.rests(session, "idle");
    const asked = one.models.requests("main").length;
    await one.stop();

    const next = await stage({ root, models: { main: words() }, isUnattended: true });
    await next.say(session, "Three.");
    await next.rests(session, "idle");
    assert.ok(asked >= 2 && next.models.requests("main").length > 0);
  });
}

test("SETTINGS-09 a new session has the new models, and the settings of the old one are not touched", async () => {
  const one = await stage({ toml: MAIN, models: { main: words(), google: words() } });
  const session = await one.create();
  await one.choose({ generator: GEMINI });
  const next = await one.create({ continues: session });
  await one.say(next, "Go.");
  await one.rests(next, "idle");
  assert.deepEqual([one.models.requests("main").length, one.models.requests("google").length > 0], [0, true]);
  assert.deepEqual((await one.shown({ generator: GEMINI })).sessions, []);
});

test("SETTINGS-09 a person who changes or removes the entry of a session by hand is told its name", async () => {
  for (const [what, change, changed] of [["changes", (text: string) => text.replace("main-1", "main-2"), "models.main.model"], ["removes", (text: string) => text.replace(/\[models\.main\](\n[^[].*)*/, "").replace("[roles]\ngenerator = \"main\"", "[roles]"), "models.main"]] as const) {
    const root = newProject();
    const one = await stage({ root, toml: MAIN, models: { main: words() } });
    const session = await one.create();
    await one.say(session, "One.");
    await one.rests(session, "idle");
    one.write(change(one.read()));
    // Live, once it is approved.
    await one.choose();
    const refused = (await one.client.call("sendInput", { params: { session } as never, body: { text: "Two.", mode: "queue" } })).refused("settings_changed");
    assert.deepEqual(refused.details!["changed"], [changed], what);
    await one.stop();
    const next = await stage({ root, models: { main: words() } });
    assert.deepEqual((await next.client.call("sendInput", { params: { session } as never, body: { text: "Two.", mode: "queue" } })).refused("settings_changed").details!["changed"], [changed], what);
  }
});
