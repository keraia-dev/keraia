// SPDX-License-Identifier: AGPL-3.0-only

// What is known about models by name: capabilities (spec 7.6) and families (spec 9.3).
// Checked against the vendors' documentation on 2026-12-23. The configuration can override
// capabilities and add models; it can name a family only where this table knows none.

import type { Capabilities } from "@keraia/schema";
import { GEMINI_MODELS, RESPONSES_MODELS } from "./protocols/models.ts";
import type { ModelConfig, ProviderId } from "./types.ts";

type Known = Required<Capabilities>;

/** A model nobody described gets nothing that could fail or mislead: plain text, small window. */
const UNKNOWN: Known = {
  tools: false, strict_tools: false, structured_output: "none", forced_tool_choice: false, sampling_params: false,
  logprobs: false, prompt_cache: false, adaptive_thinking: false, context_window: 32_000, max_output: 4_096,
};

/** API version 2026-10-21, which the SDK sends, takes no sampling parameters on any model. */
const CLAUDE: Known = {
  tools: true, strict_tools: true, structured_output: "anthropic_output_config", forced_tool_choice: false, sampling_params: false,
  logprobs: false, prompt_cache: true, adaptive_thinking: true, context_window: 1_000_000, max_output: 128_000,
};
const CLAUDE_FORCED: Known = { ...CLAUDE, forced_tool_choice: true };

/**
 * From GPT-5.4 on, Chat Completions refuses tools unless reasoning is off, and most later models
 * cannot turn it off. So these models get tools through structured output (envelope.ts).
 */
const GPT: Known = {
  tools: false, strict_tools: false, structured_output: "json_schema", forced_tool_choice: false, sampling_params: false,
  logprobs: false, prompt_cache: true, adaptive_thinking: false, context_window: 1_050_000, max_output: 128_000,
};

const CLAUDE_MODELS: Record<string, Known> = {
  "claude-fable-5-2": CLAUDE, "claude-mythos-5-2": CLAUDE, "claude-fable-5-1": CLAUDE, "claude-mythos-5-1": CLAUDE,
  "claude-fable-5": CLAUDE_FORCED, "claude-mythos-5": CLAUDE_FORCED,
  "claude-opus-5-6": CLAUDE, "claude-opus-5-5": CLAUDE, "claude-opus-5": CLAUDE_FORCED,
  "claude-opus-4-8": CLAUDE_FORCED, "claude-opus-4-7": CLAUDE_FORCED, "claude-opus-4-6": CLAUDE_FORCED,
  "claude-sonnet-5-6": CLAUDE, "claude-sonnet-5-5": CLAUDE, "claude-sonnet-5": CLAUDE_FORCED, "claude-sonnet-4-6": CLAUDE_FORCED,
  "claude-haiku-5-5": CLAUDE_FORCED,
  "claude-haiku-4-5": { ...CLAUDE_FORCED, adaptive_thinking: false, context_window: 200_000, max_output: 64_000 },
};

const GPT_MODELS: Record<string, Known> = {
  "gpt-6.3-astra": GPT, "gpt-6.2-astra": GPT, "gpt-6.2-sol": GPT, "gpt-6.1-sol": GPT, "gpt-6.1-terra": GPT,
  "gpt-6-astra": GPT, "gpt-6-sol": GPT, "gpt-6-luna": GPT,
  "gpt-5.6-sol": GPT, "gpt-5.6-terra": GPT, "gpt-5.6-luna": GPT, "gpt-5.5": GPT, "gpt-5.4": GPT,
  "gpt-5.4-mini": { ...GPT, context_window: 400_000 },
  "gpt-5.2": { ...GPT, tools: true, strict_tools: true, forced_tool_choice: true, context_window: 400_000 },
};

/** The clients offer a model our tools and check no arguments, take a schema for an answer, and go on in one conversation; they take no sampling parameters. */
const viaClient = (models: Record<string, Known>, window = Infinity) => Object.fromEntries(Object.entries(models).map(([name, known]) => [name, {
  ...known, tools: true, strict_tools: false, structured_output: "json_schema", forced_tool_choice: false, sampling_params: false, logprobs: false, prompt_cache: true,
  context_window: Math.min(known.context_window, window),
} satisfies Known]));
/** What its own catalogue gives most models. It also takes no prompt longer than 2^20 characters. */
const CODEX_WINDOW = 272_000;

const TABLE: Record<ProviderId, Record<string, Known>> = {
  anthropic: CLAUDE_MODELS, "openai-chat": GPT_MODELS, "openai-responses": RESPONSES_MODELS, gemini: GEMINI_MODELS, "claude-cli": viaClient(CLAUDE_MODELS), "codex-cli": viaClient(GPT_MODELS, CODEX_WINDOW), faux: {},
};
const CLIENT_DEFAULT: Known = { ...UNKNOWN, tools: true, structured_output: "json_schema", prompt_cache: true };

const SNAPSHOT = /-(\d{8}|\d{4}-\d{2}-\d{2})$/;

export function capabilitiesOf(config: Pick<ModelConfig, "provider" | "model" | "capabilities">): Known {
  const table = TABLE[config.provider];
  const name = config.model.replace(SNAPSHOT, "");
  const known = Object.hasOwn(table, name) ? table[name]! : config.provider.endsWith("-cli") ? CLIENT_DEFAULT : UNKNOWN;
  return { ...known, ...config.capabilities };
}

/** Whether the tables here or beside the protocols know the model, so that nobody has to guess. */
export const isDescribed = ({ provider, model }: Pick<ModelConfig, "provider" | "model">): boolean => Object.hasOwn(TABLE[provider], model.replace(SNAPSHOT, ""));

/**
 * Same family means shared training lineage, so vendors' open and distilled siblings count as one:
 * calling them different would overstate how independent an auditor is.
 */
const FAMILIES: [family: string, name: RegExp][] = [
  ["anthropic/claude", /claude/],
  ["openai/gpt", /(^|[/:_-])(gpt|chatgpt|codex|o[134])(?=[-.:_\d]|$)/],
  ["google/gemini", /gemini|gemma/],
  ["meta/llama", /(^|[^o])llama/],
  ["alibaba/qwen", /qwen|qwq|qvq/],
  ["mistral", /mistral|mixtral|ministral|codestral|devstral|magistral/],
  ["deepseek", /deepseek/],
  ["microsoft/phi", /(^|[/:_-])phi-?\d/],
  ["zhipu/glm", /(^|[/:_-])glm-?\d/],
  ["moonshot/kimi", /kimi/],
  ["xai/grok", /grok/],
  ["cohere/command", /(^|[/:_-])command-/],
];
/** Published under the DeepSeek name, but distilled into Qwen and Llama bases of these sizes. */
const DEEPSEEK_DISTILL = /deepseek-r1.*(distill|[:-](1\.5|7|8|14|32|70)b)/;

/** The directories of a model file. Local servers name a model by its path, and `llama.cpp` is a directory many files lie in. */
const DIRECTORIES = /^(?=[~./\\]|[a-z]:[\\/]|.*\.(?:gguf|ggml|bin|safetensors)$).*[\\/]/;

const UNKNOWN_NAME = "unknown";

/** The family a model name shows. A name that shows none, or more than one, gives `unknown`. */
export function familyOf(model: string): string {
  const name = model.toLowerCase().replace(DIRECTORIES, "");
  if (DEEPSEEK_DISTILL.test(name)) return UNKNOWN_NAME;
  const found = FAMILIES.filter(([, pattern]) => pattern.test(name));
  return found.length === 1 ? found[0]![0] : UNKNOWN_NAME;
}

/**
 * Whether the answering model is the requested one. Vendors resolve a name to a dated snapshot of
 * itself; anything else, also a "better" model, is another verifier.
 */
export function isSameModel(requested: string, answered: string): boolean {
  if (answered === UNKNOWN_NAME) return false;
  return answered === requested || (!SNAPSHOT.test(requested) && answered.replace(SNAPSHOT, "") === requested);
}

/** A server that repeats the alias says how it was asked, not who answered. */
export function identify(config: Pick<ModelConfig, "model" | "alias" | "family">, answered: string | undefined): { model: string; family: string; familyDeclared?: true } {
  if (!answered || (answered === config.alias && !isSameModel(config.model, answered))) return { model: UNKNOWN_NAME, family: UNKNOWN_NAME };
  const family = familyOf(answered);
  if (family !== UNKNOWN_NAME || config.family === undefined || !isSameModel(config.model, answered)) return { model: answered, family };
  return { model: answered, family: config.family, familyDeclared: true };
}
