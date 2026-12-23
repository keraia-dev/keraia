// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { SERVICES, modelsOf } from "@keraia/providers";
import { modelProblem, variableProblem } from "../../src/settings/keys.ts";
import { GEMINI, OPUS, PLAIN, assertAbsent, ownAt, room, test } from "./support.ts";

/** In the forms that the vendors of the catalogue give their keys. Invented, and split so that no search for keys finds them here. */
const TAIL = "canary7Qh2VxLw9ZtR4mKpB8nYs3Dc";
const KEYS = ["sk-ant-api03-", "sk-proj-", "sk-or-v1-", "sk-", "AIza", "AQ.", "gsk_", "xai-", "hf_", "csk-", "fw_", "nvapi-", "pplx-", "tgp_v1_", "vck_", "r8_"].map((start) => `${start}${TAIL}`);
const BARE = ["canary7Qh2VxLw9ZtR4mKpB8nYs3Dc12", "0ca9a4ab-1c2d-4e3f-8a9b-canary000000".replace("canary", "c0a5a1")];
const ALL = [...KEYS, ...BARE];

/** Every file of the project, as the server has left it. */
const kept = (folder: string): string => readdirSync(folder, { recursive: true, encoding: "utf8" }).map((name) => join(folder, name)).filter((path) => statSync(path).isFile()).map((path) => readFileSync(path, "latin1")).join("\n");

test("SETTINGS-17 a key in any field is refused with the name of the field, and is nowhere afterwards", async () => {
  const one = await room();
  const said: unknown[] = [];
  const { revision } = await one.settings();
  const head = one.events().length;
  for (const key of ALL) {
    const own = "https://models.example.org/v1";
    const cases: [field: string, choice: object][] = [
      ["model", { ...OPUS, model: key }], ["model", ownAt(own, { model: key })], ["keyVariable", { ...OPUS, keyVariable: key }], ["keyVariable", ownAt(own, { keyVariable: key })],
      ["address", ownAt(`https://user:${key}@models.example.org/v1`)], ["address", ownAt(`${own}?key=${key}`)], ["address", ownAt(`${own}#${key}`)], ["service", { ...OPUS, service: key }],
      ...(KEYS.includes(key) ? [["address", ownAt(`https://models.example.org/${key}/v1`)] as [string, object]] : []),
    ];
    for (const [field, choice] of cases) {
      const refused = (await one.preview({ extractor: choice as never }, revision!)).refused("invalid_request");
      assert.deepEqual((refused.details!["fields"] as { path: string }[]).map(({ path }) => path), [`/roles/extractor/${field}`], `${field}: ${JSON.stringify(refused)}`);
      said.push(refused);
      said.push((await one.apply({ revision: revision!, consent: revision! }, { extractor: choice as never })).refused("invalid_request"));
    }
  }
  for (const name of ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN"]) {
    const { details } = (await one.preview({ extractor: ownAt("https://models.example.org/v1", { keyVariable: name }) })).refused("invalid_request");
    assert.equal((details!["fields"] as { path: string }[])[0]!.path, "/roles/extractor/keyVariable");
  }
  assert.equal(one.events().length, head);
  await one.stop();
  assertAbsent([TAIL, ...BARE], said, one.seams.log.entries, kept(one.root));
});

test("SETTINGS-17 a key in keraia.toml is not repeated, neither from the file nor from the settings in force", async () => {
  for (const key of ALL) {
    const one = await room();
    for (const line of [`api_key_env = "${key}"`, `base_url = "https://x.example.org/v1?key=${key}"`, `base_url = "https://u:${key}@x.example.org/v1"`]) {
      one.write(`${PLAIN}[models.own]\nprovider = "openai-chat"\nmodel = "m"\n${line}\n`);
      const settings = await one.settings();
      assert.deepEqual([settings.file.state, settings.file.fields!.map(({ path }) => path)], ["invalid", [`models.own.${line.split(" ")[0]}`]]);
      assertAbsent([key], settings, (await one.preview({ auditor: GEMINI })).refused("settings_invalid"), one.seams.log.entries);
    }
  }
  // As the name of a setting it is one that nobody knows.
  const two = await room();
  two.write(`${PLAIN}[human]\n${KEYS[0]} = 1\n`);
  assertAbsent([KEYS[0]!], await two.settings());

  // Whoever started the server with such a file has said yes to it. It is used, and not shown.
  const [key] = KEYS;
  const one = await room({ toml: `${PLAIN}[models.own]\nprovider = "openai-chat"\nmodel = "${key}"\nbase_url = "https://u:${key}@x.example.org/v1?key=${key}"\napi_key_env = "${key}"\n[roles]\nextractor = "own"\n` });
  const settings = await one.settings();
  assert.deepEqual([settings.setup.entries[0]!.host, settings.setup.entries[0]!.keyVariable], ["x.example.org", undefined]);
  one.write(one.read().replaceAll(key!, "KEY_OF_MINE").replace("u:KEY_OF_MINE@", "").replace("?key=KEY_OF_MINE", "").replace('model = "KEY_OF_MINE"', 'model = "m"'));
  const shown = await one.shown();
  assert.equal(shown.changes.length, 3);
  assertAbsent([key!], settings, shown, one.seams.log.entries);
});

test("SETTINGS-17 the names of all models and variables of the catalogue pass, and those that people make", () => {
  const refused = SERVICES.flatMap(({ id }) => Object.keys(modelsOf(id))).filter((name) => modelProblem(name) !== undefined);
  assert.deepEqual(refused, []);
  const variables = [...SERVICES.flatMap(({ keyVariable }) => keyVariable ?? []), "HF_ACCESS_TOKEN", "XAI_API_KEY_2", "SK_MODELS_API_KEY", "KEY_OF_MINE_AND_NOBODY_ELSE", "_A"];
  assert.deepEqual(variables.filter((name) => variableProblem(name) !== undefined), []);
});
