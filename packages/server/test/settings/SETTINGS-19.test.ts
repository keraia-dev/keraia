// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { SERVICES, abilitiesOf, factsOf, fitOf, modelsOf, providerFor } from "@keraia/providers";
import type { RoleChoice, RoleChoices, SettingsPreview } from "../../src/contract/index.ts";
import { GEMINI, PLAIN, computer, ollama, ownAt, room, stage, test } from "./support.ts";

type Entry = Parameters<typeof fitOf>[1];
/** A real model of the catalogue that is like this. */
function modelLike(what: string, is: (entry: Entry) => boolean): Extract<RoleChoice, { use: "service" }> {
  for (const { id, kind, ways } of SERVICES) {
    if (kind === "agent" || kind === "local" || ways[0]!.address === null) continue;
    for (const model of Object.keys(modelsOf(id))) {
      const provider = providerFor(id, model);
      if (provider && is({ service: id, provider, model })) return { use: "service", service: id, model };
    }
  }
  assert.fail(`the catalogue has no model ${what}`);
}
const problems = ({ setup }: SettingsPreview) => setup.problems.filter(({ code }) => code !== "key_missing").map(({ role, code, blocks }) => [role, code, blocks]);
const declared = ({ changes }: SettingsPreview) => changes.filter(({ name }) => name.endsWith(".capabilities")).map(({ name, value, by, reportedBy }) => ({ name, value, by, ...(reportedBy && { reportedBy }) }));

test("SETTINGS-19 a model of the catalogue is judged by what the catalogue knows, and nothing is declared for it", async () => {
  const one = await room();
  const mute = modelLike("with neither tools nor a schema", (entry) => fitOf("generator", entry).reason === "no_tools");
  const formal = modelLike("with a schema only", (entry) => { const { tools, structuredOutput } = abilitiesOf(entry); return !tools && structuredOutput === "schema" && fitOf("generator", entry).fit === "yes"; });
  const loose = modelLike("without structured output", (entry) => fitOf("auditor", entry).reason === "no_structured_output");
  const unknown = { use: "service", service: "groq", model: "example-of-tomorrow-1" } as const;
  assert.equal(factsOf("groq", unknown.model), undefined);
  const cases: [RoleChoices, unknown[]][] = [
    [{ generator: mute }, [["generator", "no_tools", true]]], [{ generator: formal }, []], [{ auditor: loose }, [["auditor", "no_structured_output", false]]],
    [{ generator: unknown }, [["generator", "unknown_model", false]]], [{ auditor: unknown }, [["auditor", "unknown_model", false]]],
  ];
  for (const [roles, expected] of cases) {
    const shown = await one.shown(roles);
    assert.deepEqual([problems(shown), declared(shown)], [expected, []], JSON.stringify(roles));
    assert.equal(shown.consent !== undefined, expected.every((problem) => (problem as unknown[])[2] === false));
  }
});

test("SETTINGS-19 at an own address the writer is assumed to call tools, and the preview says that nobody has checked it", async () => {
  const one = await room();
  const own = ownAt("https://models.example.org/v1");
  const shown = await one.shown({ generator: own, checker: own });
  assert.deepEqual(declared(shown), [{ name: "models.own.capabilities", value: "{ tools = true }", by: "choice" }]);
  assert.deepEqual(problems(shown), [["generator", "unknown_model", false], ["checker", "unknown_model", false]]);
  assert.match(shown.setup.problems[0]!.message, /assumption that nobody has checked/);
  assert.deepEqual(shown.setup.entries.map(({ entry, usedBy }) => [entry, usedBy]), [["own", ["generator", "checker"]]], "one entry is enough for both");
  assert.deepEqual(declared(await one.shown({ checker: own })), []);
});

test("SETTINGS-19 what a server on this computer reports is written down with its name, and only then", async () => {
  const server = await ollama([{ name: "calls:8b", capabilities: ["completion", "tools"] }, { name: "talks:8b", capabilities: ["completion"] }]);
  const world = computer({ local: { ollama: server.url } });
  const one = await room({ world });
  const at = (model: string) => ({ use: "service", service: "ollama", model }) as const;
  const shown = await one.shown({ generator: at("calls:8b"), extractor: at("calls:8b") });
  assert.deepEqual(declared(shown), [{ name: "models.ollama.capabilities", value: "{ tools = true }", by: "choice", reportedBy: "Ollama" }]);
  assert.deepEqual(problems(shown).filter(([role]) => role === "generator"), []);
  for (const roles of [{ generator: at("talks:8b") }, { generator: at("nobody-has:8b") }, { extractor: at("calls:8b") }]) assert.deepEqual(declared(await one.shown(roles)), [], JSON.stringify(roles));

  // Nobody has to be there for the approval.
  await server.close();
  assert.equal((await one.apply(shown, { generator: at("calls:8b"), extractor: at("calls:8b") })).ok().changed, true);
  assert.match(one.read(), /\[models\.ollama\]\nservice = "ollama"\nprovider = "openai-chat"\nmodel = "calls:8b"\ncapabilities = \{ tools = true \}\n/);
});

test("SETTINGS-19 what the file says about a model counts more than the catalogue", async () => {
  const one = await room({ toml: `${PLAIN}[models.g]\nservice = "google"\nprovider = "gemini"\nmodel = "gemini-helium"\ncapabilities = { tools = false, structured_output = "none" }\n` });
  assert.deepEqual(problems(await one.shown({ generator: { use: "entry", entry: "g" } })), [["generator", "no_tools", true]]);
  assert.deepEqual(problems(await one.shown({ generator: GEMINI })), []);
});

test("SETTINGS-19 a model that cannot do it after all ends the first turn, and nothing it says becomes text", async () => {
  const one = await stage({ models: { own: [{ steps: [{ fail: "invalid_request", detail: "this model does not support tools" }] }] } });
  await one.choose({ generator: ownAt("https://models.example.org/v1") });
  const session = await one.create();
  await one.say(session, "Go.");
  await one.rests(session, "paused", "provider_error");
  assert.ok(!one.events().some(({ type }) => type === "claim.asserted" || type === "assistant.visible"));
});
