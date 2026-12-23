// SPDX-License-Identifier: AGPL-3.0-only

// What the models can do through the protocols in this directory. Checked against the documentation of the vendors on
// 2026-12-23 (docs/research/2026-12-23-api-protocols.md); no live request has confirmed it.

import type { Capabilities } from "@keraia/schema";

type Known = Required<Capabilities>;

/** Unlike through Chat Completions, they call tools and think at the same time. */
const GPT: Known = {
  tools: true, strict_tools: true, structured_output: "json_schema", forced_tool_choice: true, sampling_params: false,
  logprobs: false, prompt_cache: true, adaptive_thinking: false, context_window: 1_050_000, max_output: 128_000,
};
const GPT_400K: Known = { ...GPT, context_window: 400_000 };

/** Not `gpt-5.5-pro` and `o3-pro`: OpenAI does not say that they can stream, and everything here is a stream. */
export const RESPONSES_MODELS: Record<string, Known> = {
  "gpt-6.3-astra": GPT, "gpt-6.2-astra": GPT, "gpt-6.2-sol": GPT, "gpt-6.1-sol": GPT, "gpt-6.1-terra": GPT,
  "gpt-6-astra": GPT, "gpt-6-sol": GPT, "gpt-6-luna": GPT,
  "gpt-5.6-sol": GPT, "gpt-5.6-terra": GPT, "gpt-5.6-luna": GPT, "gpt-5.5": GPT, "gpt-5.4": GPT,
  // Its page lists tools, but no structured outputs and no cache.
  "gpt-5.4-pro": { ...GPT, strict_tools: false, structured_output: "none", prompt_cache: false },
  "gpt-5.4-mini": GPT_400K, "gpt-5.3-codex": GPT_400K, "gpt-5.2": GPT_400K,
};

/** They cache by themselves. `adaptive_thinking` asks for summaries of the thoughts, which every one of them has. */
const GEMINI: Known = {
  tools: true, strict_tools: true, structured_output: "json_schema", forced_tool_choice: true, sampling_params: false,
  logprobs: false, prompt_cache: false, adaptive_thinking: true, context_window: 1_048_576, max_output: 65_536,
};

export const GEMINI_MODELS: Record<string, Known> = {
  "gemini-helium": GEMINI, "gemini-4-carbon": GEMINI, "gemini-4-neon": GEMINI, "gemini-4-hydrogen": GEMINI,
  "gemini-3.8-flash": GEMINI, "gemini-3.6-flash": GEMINI, "gemini-3.5-flash-lite": GEMINI, "gemini-3.1-flash-lite": GEMINI,
  "gemini-3.1-pro-preview": GEMINI, "gemini-3-flash-preview": GEMINI,
};
