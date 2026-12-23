// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { newProject } from "../support/project.ts";
import { FAUX, GEMINI, PLAIN, json, room, stage, standIn, test } from "./support.ts";

const MAIN = `${PLAIN}[models.main]\n${FAUX}\nmodel = "main-1"\n[models.spare]\n${FAUX}\nmodel = "spare-1"\n[roles]\ngenerator = "main"\n`;

test("SETTINGS-26 other settings wait for a restart, also when a choice is applied, and what is recorded is what is in force", async () => {
  const root = newProject();
  const one = await room({ root, toml: MAIN });
  one.write(`${one.read()}[sources]\nlibrary = ["library/", "/tmp/papers"]\n[web]\nsearch = "searxng"\nsearxng_url = "https://search.example.org"\n`);
  const { file } = await one.settings();
  assert.deepEqual([file.state, file.edited, file.needsRestart.toSorted()], ["edited", [], ["sources.library", "web.search", "web.searxng_url"]]);
  const shown = await one.choose({ auditor: GEMINI });
  assert.ok(shown.changes.every(({ name }) => /^(models\.google\.|roles\.auditor$)/.test(name)), JSON.stringify(shown.changes));
  const recorded = one.events().findLast((event) => event.type === "config.recorded")!.data as { config: { web: { search: string }; sources: { library: string[] }; roles: { auditor: string } } };
  assert.deepEqual([recorded.config.web.search, recorded.config.sources.library, recorded.config.roles.auditor], ["none", ["library/"], "google"]);
  assert.deepEqual((await one.settings()).file.needsRestart.toSorted(), ["sources.library", "web.search", "web.searxng_url"]);
  await one.stop();
  // What reaches beyond the folder is still a question of the launcher.
  await assert.rejects(room({ root, isUnattended: true }), { code: "project_not_trusted" });
});

test("SETTINGS-26 a new address, another model and an entry that is gone are shown before anything uses them", async () => {
  const behind = await standIn((_request, response) => json(response, { data: [] }));
  const one = await stage({ toml: MAIN, models: { main: [], spare: [] } });
  one.write(one.read().replace('model = "spare-1"', `model = "spare-2"\nbase_url = "https://models.example.org/v1"`).replace("generator = \"main\"", "generator = \"spare\""));
  const { file, setup } = await one.settings();
  assert.deepEqual([file.state, file.edited.toSorted(), setup.roles.generator.entry], ["edited", ["models.spare.base_url", "models.spare.model", "roles.generator"], "main"]);

  // A session that begins now has what is in force.
  await one.create();
  const { roles } = one.events().findLast((event) => event.type === "session.started")!.data as { roles: { generator: { model: string } } };
  assert.equal(roles.generator.model, "main-1");

  const shown = await one.shown();
  assert.deepEqual(shown.changes.map(({ name, was, value, by }) => [name, was, value, by]), [
    ["models.spare.model", '"spare-1"', '"spare-2"', "file"], ["models.spare.base_url", undefined, '"https://models.example.org/v1"', "file"], ["roles.generator", '"main"', '"spare"', "file"],
  ]);
  assert.deepEqual(shown.destinations.map(({ host, roles: senders, isNew }) => [host, senders, isNew]), [["models.example.org", ["generator"], true]]);
  const before = one.read();
  (await one.apply(shown)).ok();
  assert.equal(one.read(), before, "the file says it already");
  assert.deepEqual([(await one.settings()).file.state, (await one.settings()).setup.roles.generator.entry], ["in_force", "spare"]);

  // An entry that a role names is gone: that is no valid file, and nothing changes.
  one.write(before.replace("[models.spare]", "[models.other]"));
  const broken = await one.settings();
  assert.deepEqual([broken.file.state, broken.file.fields!.map(({ path }) => path), broken.setup.roles.generator.entry], ["invalid", ["roles.generator"], "spare"]);
  assert.equal(behind.requests.length, 0);
});

test("SETTINGS-26 after a restart instead of an approval, the launcher asks about a changed address", async () => {
  const root = newProject();
  const one = await room({ root, toml: MAIN });
  one.write(one.read().replace('model = "main-1"', 'model = "main-1"\nbase_url = "https://models.example.org/v1"'));
  await one.stop();
  await assert.rejects(room({ root, isUnattended: true }), ({ code, details }: { code: string; details: { settings: { name: string; value: unknown }[] } }) => {
    assert.equal(code, "project_not_trusted");
    assert.ok(details.settings.some(({ name, value }) => name === "models.main.base_url" && value === "https://models.example.org/v1"));
    return true;
  });
});
