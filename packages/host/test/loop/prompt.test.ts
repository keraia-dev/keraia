// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { GENERATOR_PROMPT, generatorPrompt, systemPrompt } from "../../src/loop/prompt.ts";
import { ownTools } from "../../src/loop/tools.ts";

const own = ownTools({ untilChecked: async () => {} }, { registries: ["openalex", "arxiv", "dblp", "crossref"], linesPerSection: 200, received: -1 }).map(({ spec }) => spec);
/** As many characters as a token has at least in English text and JSON. */
const tokens = (text: string): number => Math.ceil(text.length / 3.5);

test("the prompt has a version, and a change of a word is a new one", () => {
  const hash = createHash("sha256").update(generatorPrompt([{ name: "shell" }, { name: "web_search" }])).digest("hex").slice(0, 16);
  assert.deepEqual({ [GENERATOR_PROMPT]: hash }, { "generator@2": "c225987e8a820341" }, "change the version in prompt.ts together with this line");
});

test("the prompt and the tools of the loop leave room for those of the others", () => {
  // The spec allows 2,800 tokens for the prompt with eight tools. Three of them, search, read and find, are not here.
  const size = tokens(systemPrompt(generatorPrompt(own), "", undefined)) + tokens(JSON.stringify(own));
  assert.ok(size < 2_300, `${size} tokens`);
});

test("the prompt says nothing about a tool that the session does not have", () => {
  assert.doesNotMatch(generatorPrompt(own), /shell|web_read|web_search/);
  assert.match(generatorPrompt([{ name: "shell" }]), /Output of the shell/);
});

test("the prompt is about work, not about labels, and has no date", () => {
  assert.doesNotMatch(generatorPrompt([{ name: "shell" }, { name: "web_search" }]), /auditor|verified|label|20\d\d/i);
});
