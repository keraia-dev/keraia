// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { startProcess } from "../support/process.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { GEMINI, OPUS, halfWritten, room, test, tomlOf } from "./support.ts";

const ROLES = { generator: OPUS, auditor: GEMINI };
const decisions = (root: string) => ledgerOf(root).filter(({ type }) => type === "human.decided");

/** After which step the process dies, whether the file is the new one then, and whether the ledger has the choice. */
const DEATHS: [step: string, isWritten: boolean, isRecorded: boolean][] = [["settings.written", false, false], ["settings.replaced", true, false], ["append.before", true, false], ["settings.recorded", true, true]];

for (const [step, isWritten, isRecorded] of DEATHS) {
  test(`SETTINGS-06 a server that dies at ${step} leaves one of two whole states, and the next start asks if text could leave`, async () => {
    const root = newProject();
    const before = readFileSync(tomlOf(root), "utf8");
    const dying = await startProcess(root, { step });
    const { client } = dying;
    const { revision } = (await client.call("getSettings")).ok();
    const { consent } = (await client.call("previewSettings", { body: { revision: revision!, roles: ROLES } })).ok();
    const key = randomUUID();
    await assert.rejects(client.call("applySettings", { key, body: { revision: revision!, roles: ROLES, consent: consent! } }));
    assert.equal((await dying.exited).signal, "SIGKILL");
    const text = readFileSync(tomlOf(root), "utf8");
    assert.equal(text !== before, isWritten);
    assert.doesNotThrow(() => Bun.TOML.parse(text));
    assert.equal(decisions(root).length, isRecorded ? 1 : 0);

    const next = await startProcess(root);
    if (isWritten) {
      // Nobody has said on this machine that text may go there, so there is no server that could send any.
      assert.ok(next.line && !next.line.ok, JSON.stringify(next.line));
      assert.equal(next.line.error.code, "project_not_trusted");
      const names = (next.line.error.details["settings"] as { name: string; value: string }[]).map(({ name, value }) => `${name} = ${value}`);
      assert.ok(names.includes("models.google.base_url = https://generativelanguage.googleapis.com/v1beta") && names.includes("models.google.api_key_env = GEMINI_API_KEY"), names.join("\n"));
    }
    const again = isWritten ? await room({ root }) : undefined;
    const alive = again?.client ?? next.client;
    assert.equal((await alive.call("getCommand", { params: { key } })).ok().state, isRecorded ? "recorded" : "not_recorded");
    assert.deepEqual(halfWritten(root), []);
    const now = (await alive.call("getSettings")).ok();
    const shown = (await alive.call("previewSettings", { body: { revision: now.revision!, roles: ROLES } })).ok();
    assert.equal(shown.changes.length === 0, isWritten);
    (await alive.call("applySettings", { body: { revision: now.revision!, roles: ROLES, consent: shown.consent! } })).ok();
    // Whoever has said yes to the launcher has agreed, and nothing is left to be recorded.
    assert.ok(decisions(root).length <= 1);
    assert.equal((await alive.call("getSettings")).ok().setup.roles.auditor.entry, "google");
  });
}

test("SETTINGS-06 a restart after an approval asks nothing, also about addresses that the file leaves out", async () => {
  const root = newProject();
  const one = await room({ root });
  await one.choose(ROLES);
  await one.stop();
  assert.doesNotMatch(one.read(), /base_url = "https:\/\/(api\.anthropic|generativelanguage)/);
  const next = await room({ root, isUnattended: true });
  const { setup, file } = await next.settings();
  assert.deepEqual([file.state, setup.roles.generator.entry, setup.roles.auditor.entry], ["in_force", "anthropic", "google"]);
});

test("SETTINGS-06 without the ledger the old settings stay in use, and the file is not written back", async () => {
  const one = await room();
  const shown = await one.shown(ROLES);
  one.seams.steps.at("append.before", () => one.seams.sync.failNext());
  (await one.apply(shown, ROLES)).refused("outcome_unknown");
  const { setup, file } = await one.settings();
  assert.deepEqual([setup.roles.generator.state, file.state], ["never_set", "edited"]);
  assert.match(one.read(), /^generator = "anthropic"$/m);
  (await one.preview(ROLES)).refused("read_only");
});

test("SETTINGS-06 the choice is allowed on this machine only after it is in the ledger", async () => {
  const root = newProject();
  const one = await room({ root });
  let decidedBefore = -1;
  one.seams.steps.at("settings.recorded", () => { decidedBefore = decisions(root).length; });
  const shown = await one.shown(ROLES);
  (await one.apply(shown, ROLES)).ok();
  assert.equal(decidedBefore, 1);
  const [config, choice] = ledgerOf(root).slice(-2);
  assert.ok(config?.type === "config.recorded" && choice?.type === "human.decided" && choice.data.decision === "choose_models");
  assert.equal(choice.data.config, config.data.hash);
  assert.deepEqual([config.command?.key, config.command?.index], [choice.command?.key, 0]);
  assert.deepEqual(choice.data.destinations, [
    { entry: "anthropic", service: "anthropic", roles: ["generator"], sends: ["conversation", "draft", "source_texts", "work_files"] }, { entry: "google", service: "google", roles: ["auditor"], sends: ["sentences"] },
  ]);
  assert.deepEqual([choice.actor.kind, choice.data.roles], ["human", ["generator", "auditor"]]);
});
