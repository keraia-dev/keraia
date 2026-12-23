// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { capabilitiesOf, familyOf, identify, isSameModel } from "../src/models.ts";
import { PROVIDERS_VERSION } from "../src/version.ts";

test("the version constant equals package.json", () => {
  assert.equal(PROVIDERS_VERSION, (JSON.parse(readFileSync(join(import.meta.dirname, "../package.json"), "utf8")) as { version: string }).version);
});

describe("families", () => {
  const cases: [string, string][] = [
    ["claude-opus-5-6", "anthropic/claude"], ["anthropic/claude-sonnet-5-6", "anthropic/claude"], ["us.anthropic.claude-opus-5-6", "anthropic/claude"],
    ["gpt-6.2-sol", "openai/gpt"], ["gpt-6-luna-2026-10-01", "openai/gpt"], ["openai/gpt-oss-120b", "openai/gpt"], ["o3-mini", "openai/gpt"],
    ["gemini-3-pro", "google/gemini"], ["gemma3:27b", "google/gemini"],
    ["llama3.3:70b", "meta/llama"], ["meta-llama/Llama-4-Scout", "meta/llama"], ["qwen3:32b", "alibaba/qwen"], ["Qwen/QwQ-32B", "alibaba/qwen"],
    ["mistral-large-3", "mistral"], ["devstral:24b", "mistral"], ["deepseek-v3.2", "deepseek"], ["deepseek-r1:671b", "deepseek"],
    ["deepseek-r1:32b", "unknown"], ["deepseek-ai/DeepSeek-R1-Distill-Qwen-32B", "unknown"],
    ["my-finetune-v2", "unknown"], ["qwen-llama-merge", "unknown"], ["ollama-custom", "unknown"], ["foo3-mini", "unknown"],
  ];
  test("a name shows its family, and a name that shows none or several gives unknown", () => {
    for (const [name, family] of cases) assert.equal(familyOf(name), family, name);
  });

  test("the configured family counts only where the answering model is the configured one and its name shows none", () => {
    const tuned = { model: "my-finetune-v2", family: "alibaba/qwen" };
    assert.deepEqual(identify(tuned, "my-finetune-v2"), { model: "my-finetune-v2", family: "alibaba/qwen", familyDeclared: true });
    assert.deepEqual(identify(tuned, "other-model"), { model: "other-model", family: "unknown" });
    // Declaring a false family for a known model does not make an auditor look independent.
    assert.deepEqual(identify({ model: "claude-opus-5-6", family: "openai/gpt" }, "claude-opus-5-6"), { model: "claude-opus-5-6", family: "anthropic/claude" });
  });

  test("a response that names no model is unknown, never the configured model", () => {
    assert.deepEqual(identify({ model: "gpt-6.2-sol", family: "openai/gpt" }, undefined), { model: "unknown", family: "unknown" });
    assert.deepEqual(identify({ model: "gpt-6.2-sol" }, ""), { model: "unknown", family: "unknown" });
  });
});

test("a file shows its family by its own name, not by the directories it lies in", () => {
  for (const [path, family] of [
    ["/home/u/llama.cpp/models/my-finetune.gguf", "unknown"], ["/home/u/llama.cpp/models/phi-4-Q4.gguf", "microsoft/phi"], ["../llama.cpp/models/ft-7b.gguf", "unknown"], ["models/llama.cpp/ft.gguf", "unknown"],
    ["~/claude/ft", "unknown"], ["C:\\models\\claude\\qwen3-8b.gguf", "alibaba/qwen"], ["lmstudio-community/Qwen3-8B-GGUF/Qwen3-8B-Q4_K_M.gguf", "alibaba/qwen"],
    // A publisher is no directory.
    ["mistralai/Voxtral-Mini", "mistral"], ["accounts/fireworks/models/llama-v3p1-8b-instruct", "meta/llama"],
  ] as const) assert.equal(familyOf(path), family, path);
});

test("the same model is the requested name or a dated snapshot of it, nothing else", () => {
  assert.ok(isSameModel("claude-haiku-4-5", "claude-haiku-4-5-20251001"));
  assert.ok(isSameModel("gpt-5.5", "gpt-5.5-2026-04-23"));
  assert.ok(isSameModel("qwen3:32b", "qwen3:32b"));
  for (const [asked, got] of [["claude-opus-5-6", "claude-opus-4-8"], ["claude-opus-5", "claude-opus-5-6"], ["gpt-5.5", "gpt-5.5-pro"], ["gpt-5.5-2026-04-23", "gpt-5.5-2026-06-01"], ["gpt-5.5-2026-04-23", "gpt-5.5"], ["unknown", "unknown"]] as const) {
    assert.ok(!isSameModel(asked, got), `${asked} is not ${got}`);
  }
});

describe("capabilities", () => {
  test("belong to the model, also under a dated name", () => {
    assert.equal(capabilitiesOf({ provider: "anthropic", model: "claude-haiku-4-5-20251001" }).context_window, 200_000);
    assert.equal(capabilitiesOf({ provider: "anthropic", model: "claude-opus-5-6" }).forced_tool_choice, false);
    assert.equal(capabilitiesOf({ provider: "openai-chat", model: "gpt-6.2-sol" }).tools, false);
  });

  test("belong to the way a model is reached as well", () => {
    const api = capabilitiesOf({ provider: "openai-chat", model: "gpt-6.2-sol" });
    const client = capabilitiesOf({ provider: "codex-cli", model: "gpt-6.2-sol" });
    assert.ok(client.context_window < api.context_window && client.context_window * 3 < 2 ** 20, "a prompt that fills the window must not be longer than codex takes");
    // Also one that no table knows. Arguments are for our gate to check, so no client is said to do it.
    for (const { tools, strict_tools, structured_output, prompt_cache } of [client, capabilitiesOf({ provider: "claude-cli", model: "claude-opus-5-6" }), capabilitiesOf({ provider: "codex-cli", model: "gpt-9" })]) {
      assert.deepEqual([tools, strict_tools, structured_output, prompt_cache], [true, false, "json_schema", true]);
    }
  });

  test("an undescribed model gets nothing it did not declare", () => {
    const plain = capabilitiesOf({ provider: "openai-chat", model: "constructor" });
    assert.deepEqual([plain.tools, plain.structured_output, plain.sampling_params, plain.context_window], [false, "none", false, 32_000]);
    const declared = capabilitiesOf({ provider: "openai-chat", model: "qwen3:32b", capabilities: { tools: true, structured_output: "json_schema", context_window: 40_960 } });
    assert.deepEqual([declared.tools, declared.structured_output, declared.context_window, declared.logprobs], [true, "json_schema", 40_960, false]);
  });
});
