// SPDX-License-Identifier: AGPL-3.0-only

// What the documentation of each service says about a request and its answer, read on 2026-12-23 at the sources that the
// entry names. A stand-in built from it refuses whatever is not documented there, which is stricter than most of the
// real servers. No key was at hand, so none of these answers comes from a request of ours.

import type { Finished } from "../../src/index.ts";
import { type Answer, type Seen, type SseEvent, json, sse } from "../support/server.ts";

export interface Documented {
  /** A model of the service that can do what the service can. */
  model: string;
  path: string;
  /** Every field of a request that is documented. Absent: no such list was found. */
  fields?: string;
  /** Words of `tool_choice`; `named` stands for the object that names a function. */
  choices?: string;
  /** Forms of `response_format`. */
  formats?: string;
  efforts?: string;
  /** Where the usage comes: in an event of its own, on the event that ends the answer, or on a repetition of that event. */
  usage: "own" | "last" | "again";
  /** Documented ends beside `stop`, `length`, `tool_calls` and `content_filter`, with what has to become of them. */
  ends?: Record<string, Finished | "malformed_output">;
}

const OPENAI = "none auto required named";
export const CHAT: Record<string, Documented> = {
  openai: { model: "gpt-6.2-sol", path: "/v1/chat/completions", choices: OPENAI, formats: "text json_object json_schema", usage: "own" },
  azure: { model: "gpt-6.2-sol", path: "/openai/v1/chat/completions", choices: OPENAI, formats: "text json_object json_schema", usage: "own" },
  google: { model: "gemini-helium", path: "/v1beta/openai/chat/completions", efforts: "minimal low medium high xhigh", formats: "json_schema", usage: "own" },
  mistral: {
    // One that does not think.
    model: "ministral-14b-2512", path: "/v1/chat/completions", choices: "auto none any required named", formats: "text json_object json_schema", efforts: "none minimal low medium high xhigh max", usage: "last", ends: { model_length: "length", error: "malformed_output" },
    fields: "frequency_penalty guardrails logprobs max_tokens messages metadata min_tokens model n parallel_tool_calls prediction presence_penalty prompt_cache_key prompt_logprobs prompt_mode random_seed reasoning_effort repetition_penalty response_format safe_prompt service_tier stop stream temperature tool_choice tools top_k top_logprobs top_p top_prompt_logprobs watermarking",
  },
  deepseek: {
    // The list also has words that it only maps to others; ours reach the model as they are or not at all.
    model: "deepseek-flash", path: "/chat/completions", choices: "none auto", formats: "text json_object", efforts: "none low high max", usage: "last", ends: { insufficient_system_resource: "malformed_output", aborted: "malformed_output" },
    fields: "messages model thinking reasoning_effort max_tokens response_format stop stream stream_options temperature top_p tools tool_choice logprobs top_logprobs user_id",
  },
  xai: {
    model: "grok-4.7", path: "/v1/chat/completions", choices: OPENAI, formats: "text json_object json_schema", efforts: "low medium high xhigh", usage: "own", ends: { end_turn: "end" },
    // Without the deprecated `max_tokens`.
    fields: "deferred frequency_penalty guidelines logprobs max_completion_tokens messages model n parallel_tool_calls presence_penalty prompt_cache_key reasoning_effort response_format safety_identifier search_parameters seed service_tier stop stream stream_options temperature tool_choice tools top_logprobs top_p user web_search_options",
  },
  moonshotai: {
    model: "kimi-k3.1-pro", path: "/v1/chat/completions", choices: OPENAI, formats: "text json_object json_schema", efforts: "low high max", usage: "own",
    fields: "logprobs max_completion_tokens messages model prediction prompt_cache_key prompt_cache_options reasoning_effort response_format safety_identifier stop stream stream_options thinking tool_choice tools top_logprobs",
  },
  zai: {
    model: "glm-5.4", path: "/api/paas/v4/chat/completions", choices: "auto", formats: "text json_object", efforts: "low high max", usage: "last", ends: { sensitive: "refusal", model_context_window_exceeded: "length", network_error: "malformed_output" },
    fields: "do_sample max_tokens messages model reasoning_effort request_id response_format stop stream temperature thinking tool_choice tool_stream tools top_p user_id",
  },
  alibaba: { model: "qwen4-max", path: "/compatible-mode/v1/chat/completions", choices: OPENAI, formats: "text json_object json_schema", usage: "own" },
  cohere: { model: "command-a-plus-05-2026", path: "/compatibility/v1/chat/completions", choices: "", formats: "json_object json_schema", efforts: "none high", usage: "last", fields: "frequency_penalty max_tokens messages model presence_penalty reasoning_effort response_format seed stop stream temperature tools top_p" },
  groq: {
    model: "openai/gpt-oss-120b", path: "/openai/v1/chat/completions", choices: OPENAI, formats: "", efforts: "none default low medium high xhigh", usage: "own",
    fields: "compound_custom disable_tool_validation documents frequency_penalty include_reasoning logit_bias logprobs max_completion_tokens messages metadata model n parallel_tool_calls presence_penalty reasoning_effort reasoning_format response_format search_settings seed service_tier stop store stream stream_options temperature tool_choice tools top_logprobs top_p user",
  },
  cerebras: {
    model: "qwen-3.8-27b", path: "/v1/chat/completions", choices: OPENAI, formats: "text json_object json_schema", efforts: "minimal low medium high xhigh max none", usage: "last",
    fields: "clear_thinking frequency_penalty logit_bias logprobs max_completion_tokens max_tokens messages min_completion_tokens min_tokens model n parallel_tool_calls prediction presence_penalty prompt_cache_key reasoning_effort reasoning_format response_format seed service_tier stop stream temperature tool_choice tools top_logprobs top_p user",
  },
  togetherai: {
    model: "deepseek-ai/DeepSeek-V4.1-Flash", path: "/v1/chat/completions", choices: OPENAI, formats: "text json_object json_schema", efforts: "low medium high", usage: "last", ends: { eos: "end" },
    fields: "chat_template_kwargs compliance context_length_exceeded_behavior echo frequency_penalty function_call logit_bias logprobs max_tokens messages min_p model n presence_penalty reasoning reasoning_effort repetition_penalty response_format safety_model seed stop stream temperature tool_choice tools top_k top_p",
  },
  "fireworks-ai": {
    model: "accounts/fireworks/models/glm-5p3", path: "/inference/v1/chat/completions", choices: "auto none any required named", formats: "text json_object json_schema grammar", efforts: "low medium high xhigh max none adaptive", usage: "own",
    fields: "context_length_exceeded_behavior echo echo_last frequency_penalty function_call functions ignore_eos logit_bias logprobs max_completion_tokens max_tokens messages metadata min_p mirostat_lr mirostat_target model n parallel_tool_calls perf_metrics_in_response prediction presence_penalty prompt_cache_isolation_key prompt_cache_key prompt_token_ids prompt_truncate_len raw_output reasoning_effort reasoning_history repetition_penalty response_format return_token_ids safe_tokenization sampling_mask seed service_tier speculation stop stream stream_options temperature thinking tool_choice tools top_k top_logprobs top_p typical_p user",
  },
  deepinfra: { model: "openai/gpt-oss-120b", path: "/v1/openai/chat/completions", choices: "", formats: "json_object json_schema", usage: "last", fields: "model messages max_tokens stream temperature top_p stop n presence_penalty frequency_penalty response_format tools service_tier fail_fast reasoning_effort" },
  sambanova: { model: "gpt-oss-120b", path: "/v1/chat/completions", choices: OPENAI, formats: "json_object json_schema", usage: "last" },
  nvidia: { model: "moonshotai/kimi-k3.1-pro", path: "/v1/chat/completions", usage: "last" },
  scaleway: { model: "gpt-oss-120b", path: "/v1/chat/completions", choices: OPENAI, formats: "json_object json_schema", usage: "own", fields: "messages model logprobs max_tokens presence_penalty response_format seed stop stream stream_options temperature tool_choice tools top_p reasoning_effort" },
  ovhcloud: {
    model: "gpt-oss-120b", path: "/v1/chat/completions", choices: OPENAI, formats: "text json_object json_schema", usage: "own", ends: { end_turn: "end", MALFORMED_FUNCTION_CALL: "malformed_output", OTHER: "malformed_output" },
    fields: "audio frequency_penalty logit_bias logprobs max_completion_tokens max_tokens messages metadata modalities model n parallel_tool_calls prediction presence_penalty prompt_cache_key query_params reasoning_effort response_format safety_identifier seed stop store stream stream_options temperature tool_choice tools top_logprobs top_p web_search_options",
  },
  nebius: {
    model: "openai/gpt-oss-120b", path: "/v1/chat/completions", choices: OPENAI, formats: "text json_object json_schema", efforts: "none minimal low medium high xhigh max", usage: "own",
    fields: "extra_body frequency_penalty logit_bias logprobs max_completion_tokens max_tokens messages model n presence_penalty reasoning_effort response_format service_tier stop store stream stream_options temperature tool_choice tools top_logprobs top_p user",
  },
  "novita-ai": { model: "deepseek/deepseek-v4-pro", path: "/openai/chat/completions", choices: "", formats: "text json_object json_schema", efforts: "", usage: "own", fields: "enable_thinking frequency_penalty logit_bias logprobs max_tokens messages min_p model n presence_penalty repetition_penalty response_format seed separate_reasoning stop stream stream_options temperature tools top_k top_logprobs top_p" },
  siliconflow: { model: "openai/gpt-oss-120b", path: "/v1/chat/completions", choices: "", formats: "json_object", efforts: "", usage: "last", ends: { eos: "end" }, fields: "enable_thinking frequency_penalty max_tokens messages min_p model n response_format stop stream temperature thinking_budget tools top_k top_p" },
  "ollama-cloud": { model: "gpt-oss:120b", path: "/v1/chat/completions", formats: "json_object json_schema", usage: "own" },
  openrouter: {
    model: "google/gemini-helium", path: "/api/v1/chat/completions", choices: OPENAI, formats: "text json_object json_schema grammar python", efforts: "max xhigh high medium low minimal none", usage: "again", ends: { error: "malformed_output" },
    fields: "cache_control debug deferred_tools frequency_penalty image_config logit_bias logprobs max_completion_tokens max_tokens messages metadata min_p modalities model models parallel_tool_calls plugins prediction presence_penalty prompt_cache_key prompt_cache_options provider reasoning reasoning_effort repetition_penalty response_format route seed service_tier session_id stop stop_server_tools_when stream stream_options temperature tool_choice tools top_a top_k top_logprobs top_p trace user",
  },
  opencode: { model: "deepseek-v4.1-flash", path: "/inference/openai/v1/chat/completions", usage: "own" },
  huggingface: { model: "openai/gpt-oss-120b", path: "/v1/chat/completions", choices: OPENAI, formats: "text json_object json_schema", usage: "own", fields: "frequency_penalty logprobs max_tokens messages model presence_penalty reasoning_effort response_format seed stop stream stream_options temperature tool_choice tool_prompt tools top_logprobs top_p" },
  vercel: { model: "google/gemini-helium", path: "/v1/chat/completions", formats: "json_object json_schema", usage: "own" },
  ollama: { model: "qwen3:8b", path: "/v1/chat/completions", choices: "", formats: "json_object json_schema", usage: "own", fields: "model messages frequency_penalty presence_penalty response_format seed stop stream stream_options temperature top_p max_tokens max_completion_tokens tools reasoning_effort reasoning" },
  lmstudio: { model: "qwen/qwen3-8b", path: "/v1/chat/completions", formats: "json_schema", usage: "own" },
  llamacpp: { model: "qwen3-8b.gguf", path: "/v1/chat/completions", formats: "json_object json_schema", usage: "own" },
  vllm: { model: "Qwen/Qwen3-8B", path: "/v1/chat/completions", formats: "json_object json_schema", usage: "own" },
};

/** The fields of a request to its Responses, by https://docs.mistral.ai/openapi.yaml. */
export const MISTRAL_RESPONSES = "model input instructions parallel_tool_calls previous_response_id truncation tools tool_choice reasoning conversation prompt text background stream store max_output_tokens temperature top_p metadata prompt_cache_key max_tool_calls moderation top_logprobs";

const words = (list: string) => list.split(" ").filter(Boolean);

/** What the service would refuse of a request, by its documentation. */
function undocumented({ body }: Seen, { fields, choices, formats, efforts }: Documented): string | undefined {
  if (fields !== undefined) for (const field of Object.keys(body)) if (!words(fields).includes(field)) return `Unknown parameter: '${field}'.`;
  const choice = body["tool_choice"];
  if (choice !== undefined && choices !== undefined && !words(choices).includes(typeof choice === "string" ? choice : "named")) return `tool_choice ${JSON.stringify(choice)} is not supported`;
  const format = body["response_format"]?.type;
  if (format !== undefined && formats !== undefined && !words(formats).includes(format)) return `response_format ${format} is not supported`;
  const effort = body["reasoning_effort"];
  if (effort !== undefined && efforts !== undefined && !words(efforts).includes(effort)) return `reasoning_effort ${effort} is not supported`;
  if (body["max_tokens"] !== undefined && body["max_completion_tokens"] !== undefined) return "two output limits";
  return undefined;
}

const USAGE = { prompt_tokens: 100, completion_tokens: 7, total_tokens: 107 };

/** An answer in the order of events that the service documents. */
export function answerOf({ model, usage }: Documented, deltas: readonly object[], end: string): SseEvent[] {
  const event = (delta: object | undefined, finish_reason: string | null, more: object = {}): SseEvent => ({ id: "c-1", object: "chat.completion.chunk", created: 1_793_084_907, model, choices: delta ? [{ index: 0, delta, finish_reason }] : [], ...more });
  const body = [event({ role: "assistant", content: "" }, null), ...deltas.map((delta) => event(delta, null))];
  if (usage === "own") return [...body, event({}, end), event(undefined, null, { usage: USAGE }), "[DONE]"];
  if (usage === "last") return [...body, event({ content: "" }, end, { usage: USAGE }), "[DONE]"];
  return [...body, event({ content: "" }, end), event({ content: "" }, end, { usage: USAGE }), "[DONE]"];
}

export const standIn = (vendor: Documented, events: readonly SseEvent[]): Answer => (response, seen) => {
  const problem = seen.path === vendor.path ? undocumented(seen, vendor) : `no such path ${seen.path}`;
  (problem === undefined ? sse(events) : json(400, { error: { message: problem, type: "invalid_request_error", code: "unknown_parameter" } }))(response, seen);
};
