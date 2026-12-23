// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { projectPaths } from "@keraia/kernel/project";
import type { FauxScript } from "@keraia/providers";
import type { RoleChoices } from "../../src/contract/index.ts";
import { familyIn } from "../../src/settings/services.ts";
import { STATEMENT, calls, planned, text, wrote } from "../sessions/support.ts";
import { newProject } from "../support/project.ts";
import { CLAUDE, CODEX, GEMINI, OPUS, PLAIN, computer, ownAt, room, stage, test } from "./support.ts";

const forbidding = (): string => {
  const root = newProject();
  const { policy } = projectPaths(root);
  writeFileSync(policy, readFileSync(policy, "utf8").replace('same_family_auditor = "allow_marked"', 'same_family_auditor = "forbid"'));
  return root;
};

test("SETTINGS-20 the auditor and the writer are compared by the families of their models, and any choice can be applied", async () => {
  const gemma = { use: "service", service: "ollama", model: "gemma3:27b" } as const;
  const cases: [RoleChoices, string | undefined][] = [
    [{ generator: OPUS, auditor: GEMINI }, "different"], [{ generator: OPUS, auditor: { ...OPUS, model: "claude-haiku-5-5" } }, "same"], [{ generator: gemma, auditor: GEMINI }, "same"],
    [{ generator: ownAt("https://models.example.org/v1"), auditor: GEMINI }, "unknown"], [{ generator: OPUS, auditor: ownAt("https://models.example.org/v1") }, "unknown"],
    [{ generator: OPUS, auditor: { use: "minicheck" } }, undefined], [{ generator: OPUS }, undefined], [{ auditor: GEMINI }, undefined],
  ];
  for (const isForbidden of [false, true]) {
    const one = await room({ root: isForbidden ? forbidding() : newProject(), world: computer() });
    for (const [roles, relation] of cases) {
      const { setup: { independence }, consent } = await one.shown(roles);
      assert.equal(independence?.relation, relation, JSON.stringify(roles));
      assert.ok(consent !== undefined);
      if (!independence) continue;
      assert.equal(independence.policy, isForbidden ? "forbid" : "allow_marked");
      assert.equal(/nothing can be released this way/.test(independence.message), isForbidden && relation !== "different", independence.message);
    }
  }
});

test("SETTINGS-20 the auditor is compared with everybody who takes part, and a colleague takes part", async () => {
  const one = await room({ world: computer() });
  const cases: [RoleChoices, string, RegExp][] = [
    [{ generator: CLAUDE, colleague: CODEX, auditor: GEMINI }, "different", /generator \(anthropic\/claude\) and the colleague \(openai\/gpt\)/],
    [{ generator: CLAUDE, colleague: CODEX, auditor: CODEX }, "same", /^Colleague and auditor are of the same family \(openai\/gpt\)/],
    [{ generator: CODEX, colleague: CODEX, auditor: CODEX }, "same", /^Generator, colleague and auditor/],
    [{ generator: CLAUDE, colleague: CLAUDE, auditor: GEMINI }, "different", /generator \(anthropic\/claude\)\.$/],
    [{ generator: CLAUDE, colleague: ownAt("https://models.example.org/v1"), auditor: GEMINI }, "unknown", /nobody can say/],
    [{ generator: CLAUDE, colleague: { use: "none" }, auditor: CODEX }, "different", /generator \(anthropic\/claude\)\.$/],
  ];
  for (const [roles, relation, words] of cases) {
    const { setup: { independence }, consent } = await one.shown(roles);
    assert.deepEqual([independence!.relation, independence!.generator, consent !== undefined], [relation, independence!.generator, true], JSON.stringify(roles));
    assert.match(independence!.message, words);
  }
});

test("SETTINGS-20 the client says nothing about the family of what it runs", () => {
  assert.equal(familyIn({ provider: "claude-cli", model: "gemini-helium" }), "google/gemini");
  assert.equal(familyIn({ provider: "openai-chat", service: "openrouter", model: "anthropic/claude-sonnet-5.6" }), "anthropic/claude");
  // What the name says counts more than what somebody has written beside it.
  assert.equal(familyIn({ provider: "openai-chat", model: "claude-opus-5-6", family: "mine" }), "anthropic/claude");
  assert.equal(familyIn({ provider: "openai-chat", model: "of-tomorrow", family: "mine" }), "mine");
});

test("SETTINGS-20 a document that a model of the auditor's family has written is named, whoever writes now", async () => {
  const entry = (name: string) => `[models.${name}]\nprovider = "faux"\nmodel = "${name}-1"\nfamily = "faux/${name}"\ncapabilities = { tools = true }\n`;
  const script: FauxScript = [calls(planned()), calls(wrote(STATEMENT)), text("Done.")];
  const one = await stage({ toml: `${PLAIN}${entry("a")}${entry("b")}[roles]\ngenerator = "a"\n`, models: { a: script, b: [] } });
  const session = await one.create();
  await one.say(session, "Write.");
  await one.rests(session, "idle");
  assert.ok(one.events().some(({ type }) => type === "claim.asserted"));
  const to = (generator: string, auditor: string) => ({ generator: { use: "entry", entry: generator }, auditor: { use: "entry", entry: auditor } }) as const;
  const { setup: { independence } } = await one.shown(to("b", "a"));
  assert.deepEqual([independence!.relation, independence!.documents], ["different", ["review"]]);
  assert.match(independence!.message, /review/);
  assert.equal((await one.shown(to("a", "b"))).setup.independence!.documents, undefined);
  await one.choose(to("b", "a"));
  assert.deepEqual((await one.settings()).setup.independence!.documents, ["review"]);
});
