// SPDX-License-Identifier: AGPL-3.0-only

// The services a person can choose, as data: another service is another entry here, not code. An entry says only what
// its sources say. Read in the vendors' own documentation on the date of the entry; what was not found is `unknown`.

import type { Dialect } from "../openai-chat.ts";
import type { Effort } from "../types.ts";

/** The protocols an entry can be reached by, as `provider` in keraia.toml names them. */
export type WayProvider = "anthropic" | "openai-chat" | "openai-responses" | "gemini";

/** vendor: runs its own models. host: runs open models of others. gateway: passes a request on. local: on this machine. agent: a program of a vendor, with its own login. */
export type Kind = "vendor" | "host" | "gateway" | "local" | "agent";

export interface Way {
  provider: WayProvider;
  /** `null`: every customer has an address of their own, of the form `addressForm`. */
  address: string | null;
  addressForm?: RegExp;
  dialect?: Dialect;
  /** What of our requests this way lets through, whatever the model can do. */
  lets: {
    tools: boolean;
    /** One named tool may be forced. */
    forced: boolean;
    /** The server holds a streamed answer to a JSON schema. */
    schema: boolean;
  };
}

export interface Checked {
  /** live: a request of ours was answered. recorded: a real answer of the server is replayed in a test. documentation: a test uses an answer rebuilt from the documentation. */
  how: "live" | "recorded" | "documentation";
  date: string;
  sources: readonly string[];
}

/** What happens to a text at the service. `unknown`: no statement was found, which does not mean no. */
export interface Terms {
  plan: "free" | "paid" | "any";
  training: "yes" | "no" | "opt_in" | "opt_out" | "unknown";
  humanReview: "yes" | "no" | "unknown";
  note: string;
  source: string;
  date: string;
}

/** Codes of its own that a service sends for what every person has to be told. */
export type Told = "key_refused" | "no_credit" | "model_unknown";

export interface Service {
  id: string;
  name: string;
  kind: Kind;
  /** The usual way first. Empty for agents. */
  ways: readonly Way[];
  /** The name of the variable that holds the key. `null`: there is none. */
  keyVariable: string | null;
  /** The service answers without the key as well. */
  keyOptional?: true;
  keyPage: string | null;
  checked: Checked;
  terms: readonly Terms[];
  codes?: Readonly<Record<string, Told>>;
  /** Its customers give models names of their own, which `alias` of an entry holds. */
  ownNames?: true;
  /** What a person should know before choosing it. */
  note?: string;
  /** The program of an agent, and the provider that speaks to it. */
  program?: string;
  client?: "claude-cli" | "codex-cli";
  /** What the person runs to sign in. We print it and never run it (docs/agents/vendor-rules.md). */
  signIn?: string;
  /** Where to get the program or the server. */
  page?: string;
  /** Roles that its terms do not allow it. */
  forbids?: readonly ("generator" | "colleague" | "extractor" | "checker" | "auditor")[];
}

const DATE = "2026-12-23";
const documented = (...sources: string[]): Checked => ({ how: "documentation", date: DATE, sources });
/** A server that answered our own requests. Its answers are kept with the tests. */
const asked = (...sources: string[]): Checked => ({ how: "live", date: DATE, sources });
const terms = (plan: Terms["plan"], training: Terms["training"], humanReview: Terms["humanReview"], note: string, source: string): Terms => ({ plan, training, humanReview, note, source, date: DATE });
/** The words of the protocol for these efforts are the same as ours. */
const efforts = (...words: Effort[]): Partial<Record<Effort, string>> => Object.fromEntries(words.map((word) => [word, word]));

const ALL = { tools: true, forced: true, schema: true };
const NO_TOOLS = { tools: false, forced: false, schema: true };
/** Nothing but the host of a customer, so that no other server can pass for it. */
const AZURE = /^https:\/\/[a-z0-9-]+\.(openai|services\.ai)\.azure\.com\/openai\/v1\/?$/i;
const chat = (address: string, dialect: Dialect = {}, lets: Way["lets"] = ALL): Way => ({ provider: "openai-chat", address, dialect, lets });
const local = (address: string): Way => ({ provider: "openai-chat", address, lets: ALL });
const HERE = terms("any", "no", "no", "The text stays on the machine that runs the server.", "");

export const SERVICES: readonly Service[] = [
  // Vendors.
  {
    id: "anthropic", name: "Anthropic", kind: "vendor", keyVariable: "ANTHROPIC_API_KEY", keyPage: "https://platform.claude.com/keys/api-keys",
    ways: [{ provider: "anthropic", address: "https://api.anthropic.com", lets: ALL }],
    checked: documented("https://platform.claude.com/docs/en/api/messages"),
    terms: [terms("any", "opt_in", "unknown", "Not used for training unless you allow it or send feedback.", "https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training")],
  },
  {
    id: "openai", name: "OpenAI", kind: "vendor", keyVariable: "OPENAI_API_KEY", keyPage: "https://platform.openai.com/api-keys",
    // With reasoning on, Chat Completions takes no tools from GPT-5.4 on (models.ts).
    ways: [{ provider: "openai-responses", address: "https://api.openai.com/v1", lets: ALL }, chat("https://api.openai.com/v1", { limit: "max_completion_tokens" }, NO_TOOLS)],
    checked: documented("https://platform.openai.com/docs/api-reference/responses", "https://platform.openai.com/docs/api-reference/chat"),
    terms: [terms("any", "opt_in", "unknown", "Not used for training unless you opt in. Kept for up to 30 days to detect abuse.", "https://developers.openai.com/api/docs/guides/your-data")],
  },
  {
    id: "azure", name: "Azure OpenAI", kind: "vendor", keyVariable: "AZURE_OPENAI_API_KEY", keyPage: "https://portal.azure.com",
    ways: [
      { provider: "openai-responses", address: null, addressForm: AZURE, lets: ALL },
      { provider: "openai-chat", address: null, addressForm: AZURE, dialect: { limit: "max_completion_tokens" }, lets: NO_TOOLS },
    ],
    checked: documented("https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle"),
    terms: [terms("any", "no", "yes", "Not used to train foundation models and not available to OpenAI. Staff may look at what the abuse monitoring flags.", "https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy")],
    ownNames: true,
    note: "`model` is the name of the model, and `alias` that of your deployment, if it has another one. If its answers name only the deployment, an auditor there is refused: write the name of the deployment as `model` then, and its `family`.",
  },
  {
    id: "google", name: "Google Gemini", kind: "vendor", keyVariable: "GEMINI_API_KEY", keyPage: "https://aistudio.google.com/api-keys",
    ways: [
      { provider: "gemini", address: "https://generativelanguage.googleapis.com/v1beta", lets: ALL },
      chat("https://generativelanguage.googleapis.com/v1beta/openai/", { efforts: efforts("low", "medium", "high", "xhigh") }),
    ],
    checked: documented("https://ai.google.dev/api/generate-content", "https://ai.google.dev/gemini-api/docs/openai"),
    terms: [
      terms("free", "yes", "yes", "Google uses what you send to improve its products, and people may read it. Do not send unpublished or confidential text. In the EEA, Switzerland and the UK the terms for paid use apply to unpaid use as well.", "https://aistudio.google.com/docs/terms"),
      terms("paid", "no", "unknown", "Not used to improve products, but logged for a limited time to detect abuse. Projects created on or after 26 October 2026 also store requests and answers for up to 55 days, unless the owner switches that off in AI Studio. Through `gemini` every request of ours forbids it. Through `openai-chat` a request cannot.", "https://aistudio.google.com/docs/logs-policy"),
    ],
    note: "Use `gemini`. The address for `openai-chat` refuses the field that forbids storing.",
  },
  {
    id: "mistral", name: "Mistral", kind: "vendor", keyVariable: "MISTRAL_API_KEY", keyPage: "https://console.mistral.ai/api-keys",
    // The schema of a request to Chat Completions is closed and has no `stream_options`.
    ways: [{ provider: "openai-responses", address: "https://api.mistral.ai/v1", lets: ALL }, chat("https://api.mistral.ai/v1", { usage: "unasked", finish: { model_length: "length" } })],
    checked: documented("https://docs.mistral.ai/openapi.yaml"),
    terms: [
      terms("free", "yes", "unknown", "Mistral may train on input and output in Free mode. You can opt out.", "https://help.mistral.ai/en/articles/347617-do-you-use-my-user-data-to-train-your-artificial-intelligence-models"),
      terms("paid", "opt_out", "unknown", "With pay-as-you-go you can opt out at any time.", "https://help.mistral.ai/en/articles/347617-do-you-use-my-user-data-to-train-your-artificial-intelligence-models"),
    ],
    note: "Use `openai-responses`. Through `openai-chat` a model that thinks, such as Mistral Large 4, answers in a form that we do not read, and every answer ends as malformed.",
  },
  {
    id: "deepseek", name: "DeepSeek", kind: "vendor", keyVariable: "DEEPSEEK_API_KEY", keyPage: "https://platform.deepseek.com/api_keys",
    // Only `json_object`, and no forced tool while the model thinks, which it does unless told otherwise.
    ways: [chat("https://api.deepseek.com", { efforts: efforts("low", "high", "max") }, { tools: true, forced: false, schema: false })],
    checked: documented("https://api-docs.deepseek.com/api/create-chat-completion", "https://api-docs.deepseek.com/quick_start/error_codes"),
    terms: [terms("any", "opt_out", "unknown", "The privacy policy allows training on what you send, with a right to opt out, and names China as the place of storage. The terms of the API do not mention training.", "https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html")],
  },
  {
    id: "xai", name: "xAI Grok", kind: "vendor", keyVariable: "XAI_API_KEY", keyPage: "https://console.x.ai",
    ways: [chat("https://api.grok.com/v1", { limit: "max_completion_tokens", efforts: efforts("low", "medium", "high", "xhigh"), finish: { end_turn: "end" } })],
    checked: documented("https://docs.grok.com/developers/rest-api-reference/inference/chat-completions"),
    terms: [terms("any", "opt_in", "unknown", "Never used for training without your explicit permission. Kept for 30 days.", "https://docs.grok.com/developers/faq/security")],
  },
  {
    id: "moonshotai", name: "Moonshot Kimi", kind: "vendor", keyVariable: "MOONSHOT_API_KEY", keyPage: "https://platform.kimi.ai/console/api-keys",
    ways: [chat("https://api.moonshot.ai/v1", { limit: "max_completion_tokens", efforts: efforts("low", "high", "max") })],
    checked: documented("https://platform.kimi.ai/docs/api/chat", "https://platform.kimi.ai/docs/api/errors"),
    terms: [terms("any", "yes", "unknown", "Content may be used to improve the services unless another agreement was made in writing.", "https://platform.kimi.ai/docs/agreement/modeluse")],
    codes: { exceeded_current_quota_error: "no_credit", incorrect_api_key_error: "key_refused", invalid_authentication_error: "key_refused", resource_not_found_error: "model_unknown" },
  },
  {
    id: "zai", name: "Z.ai GLM", kind: "vendor", keyVariable: "ZAI_API_KEY", keyPage: "https://z.ai/manage-apikey/apikey-list",
    // `tool_choice` knows only `auto`, `response_format` only `json_object`; `stream_options` is not documented.
    ways: [chat("https://api.z.ai/api/paas/v4", { usage: "unasked", efforts: efforts("low", "high", "max"), finish: { sensitive: "refusal", model_context_window_exceeded: "length" } }, { tools: true, forced: false, schema: false })],
    checked: documented("https://docs.z.ai/api-reference/llm/chat-completion", "https://docs.z.ai/api-reference/api-code"),
    terms: [terms("any", "no", "unknown", "No training on content, except as far as needed to prevent abuse.", "https://docs.z.ai/legal-agreement/privacy-policy")],
    codes: { 1113: "no_credit", 1308: "no_credit", 1309: "no_credit", 1310: "no_credit", 1311: "model_unknown", 1211: "model_unknown", 1000: "key_refused", 1001: "key_refused", 1003: "key_refused" },
  },
  {
    id: "alibaba", name: "Alibaba Model Studio (Qwen)", kind: "vendor", keyVariable: "DASHSCOPE_API_KEY", keyPage: "https://modelstudio.console.alibabacloud.com",
    ways: [chat("https://dashscope-intl.aliyuncs.com/compatible-mode/v1")],
    checked: documented("https://www.alibabacloud.com/help/en/model-studio/qwen-api-via-openai-chat-completions", "https://www.alibabacloud.com/help/en/model-studio/qwen-structured-output"),
    terms: [terms("any", "opt_in", "unknown", "Not used for training without your consent. Kept for no more than 30 days.", "https://www.alibabacloud.com/help/en/model-studio/data-retention-policy")],
    note: "The address is the international one. A model that cannot follow a schema answers all the same, so the shape of its answers is only as good as our own check.",
  },
  {
    id: "cohere", name: "Cohere", kind: "vendor", keyVariable: "COHERE_API_KEY", keyPage: "https://dashboard.cohere.com/api-keys",
    // Neither `stream_options` nor `tool_choice` is on its list, so tools go through the schema (envelope.ts).
    ways: [chat("https://api.cohere.ai/compatibility/v1", { usage: "unasked", efforts: efforts("high") }, NO_TOOLS)],
    checked: documented("https://docs.cohere.com/docs/compatibility-api"),
    terms: [
      terms("paid", "opt_out", "unknown", "You can switch training off in the dashboard. Deleted after 30 days.", "https://cohere.com/enterprise-data-commitments"),
      terms("free", "unknown", "unknown", "The commitments for paying customers do not cover trial keys.", "https://cohere.com/enterprise-data-commitments"),
    ],
  },
  {
    id: "minimax", name: "MiniMax", kind: "vendor", keyVariable: "MINIMAX_API_KEY", keyPage: "https://platform.minimax.io/console/keys",
    ways: [{ provider: "anthropic", address: "https://api.minimax.io/anthropic", lets: { tools: true, forced: false, schema: false } }],
    checked: documented("https://platform.minimax.io/docs/api-reference/text-anthropic-api"),
    terms: [terms("any", "unknown", "unknown", "No statement of MiniMax about the API was found.", "https://platform.minimax.io/docs/guides/privacy-policy")],
  },

  // Hosts.
  {
    id: "groq", name: "Groq", kind: "host", keyVariable: "GROQ_API_KEY", keyPage: "https://console.groq.com/keys",
    // "Streaming and tool use are not currently supported with Structured Outputs", and we always stream.
    ways: [chat("https://api.groq.com/openai/v1", { limit: "max_completion_tokens" }, { tools: true, forced: true, schema: false })],
    checked: documented("https://console.groq.com/docs/api-reference", "https://console.groq.com/docs/structured-outputs"),
    terms: [terms("any", "unknown", "unknown", "By default inputs and outputs are not kept, except to look into failures and abuse; you can switch that off as well. Training is not mentioned.", "https://console.groq.com/docs/your-data")],
  },
  {
    id: "cerebras", name: "Cerebras", kind: "host", keyVariable: "CEREBRAS_API_KEY", keyPage: "https://cloud.cerebras.ai",
    ways: [chat("https://api.cerebras.ai/v1", { usage: "unasked", limit: "max_completion_tokens" })],
    checked: documented("https://inference-docs.cerebras.ai/api-reference/chat-completions", "https://inference-docs.cerebras.ai/capabilities/structured-outputs"),
    terms: [terms("any", "unknown", "unknown", "Cerebras says that it does not retain inputs and outputs.", "https://www.cerebras.ai/privacy-policy")],
    note: "A schema may hold 5,000 characters of names and listed values.",
  },
  {
    id: "togetherai", name: "Together AI", kind: "host", keyVariable: "TOGETHER_API_KEY", keyPage: "https://api.together.ai/settings/api-keys",
    ways: [chat("https://api.together.ai/v1", { usage: "unasked", efforts: efforts("low", "medium", "high"), finish: { eos: "end" } })],
    checked: documented("https://docs.together.ai/reference/chat-completions"),
    terms: [terms("any", "opt_in", "unknown", "Not used for training unless you opt in. New organizations start with storage switched off.", "https://docs.together.ai/docs/administration/privacy")],
  },
  {
    id: "fireworks-ai", name: "Fireworks AI", kind: "host", keyVariable: "FIREWORKS_API_KEY", keyPage: "https://app.fireworks.ai/settings/users/api-keys",
    ways: [chat("https://api.fireworks.ai/inference/v1")],
    checked: documented("https://docs.fireworks.ai/api-reference/post-chatcompletions"),
    terms: [terms("any", "unknown", "unknown", "Prompts and answers of open models are neither logged nor stored unless you opt in.", "https://docs.fireworks.ai/guides/security_compliance/data_handling")],
  },
  {
    id: "deepinfra", name: "DeepInfra", kind: "host", keyVariable: "DEEPINFRA_API_KEY", keyPage: "https://deepinfra.com/dash/keys",
    // Where the choice of tools is not documented, they go through the schema (envelope.ts). The same holds for Novita.
    ways: [chat("https://api.deepinfra.com/v1/openai", { usage: "unasked" }, NO_TOOLS)],
    checked: documented("https://docs.deepinfra.com/chat/overview", "https://docs.deepinfra.com/chat/structured-outputs", "https://docs.deepinfra.com/chat/streaming"),
    terms: [terms("any", "no", "unknown", "Neither stored nor used for training. For models of Google and Anthropic the terms of those vendors apply.", "https://docs.deepinfra.com/account/data-privacy")],
  },
  {
    id: "sambanova", name: "SambaNova", kind: "host", keyVariable: "SAMBANOVA_API_KEY", keyPage: "https://cloud.sambanova.ai/apis",
    // It refuses every parameter it does not list, and `stream_options` was not found in its documentation.
    ways: [chat("https://api.sambanova.ai/v1", { usage: "unasked" })],
    checked: documented("https://docs.sambanova.ai/docs/en/features/function-calling", "https://docs.sambanova.ai/docs/en/api-reference/using-the-api/api-error-codes"),
    terms: [terms("any", "unknown", "unknown", "No binding statement about the API was found.", "https://sambanova.ai/privacy-policy")],
  },
  {
    id: "nvidia", name: "NVIDIA API Catalog", kind: "host", keyVariable: "NVIDIA_API_KEY", keyPage: "https://build.nvidia.com/settings/api-keys",
    // Every model has a reference of its own, so only what all of them share is used.
    ways: [chat("https://integrate.api.nvidia.com/v1", { usage: "unasked" }, { tools: true, forced: false, schema: false })],
    checked: documented("https://docs.api.nvidia.com/nim/reference/llm-apis"),
    terms: [terms("free", "yes", "unknown", "A trial service. Its terms forbid confidential content and allow NVIDIA to use content to improve its products, AI models included.", "https://assets.ngc.nvidia.com/products/api-catalog/legal/NVIDIA%20API%20Trial%20Terms%20of%20Service.pdf")],
  },
  {
    id: "scaleway", name: "Scaleway", kind: "host", keyVariable: "SCW_SECRET_KEY", keyPage: "https://console.scaleway.com/iam/api-keys",
    ways: [chat("https://api.scaleway.ai/v1")],
    checked: documented("https://github.com/scaleway/docs-content/blob/main/pages/generative-apis/api-cli/using-chat-api.mdx"),
    terms: [terms("any", "no", "no", "Inputs and outputs are neither stored nor read, except while a batch runs. Processed in France.", "https://www.scaleway.com/en/docs/generative-apis/reference-content/data-privacy/")],
  },
  {
    id: "ovhcloud", name: "OVHcloud AI Endpoints", kind: "host", keyVariable: "OVH_AI_ENDPOINTS_ACCESS_TOKEN", keyOptional: true, keyPage: "https://endpoints.ai.cloud.ovh.net",
    ways: [chat("https://oai.endpoints.kepler.ai.cloud.ovh.net/v1", { finish: { end_turn: "end" } })],
    // One anonymous request: gpt-oss-20b streamed an object after a schema, with its usage, the end of the protocol and its own name. Tools and efforts rest on the documentation.
    checked: asked("https://oai.endpoints.kepler.ai.cloud.ovh.net/openapi.json", "https://help.ovhcloud.com/csm/en-public-cloud-ai-endpoints-capabilities"),
    terms: [terms("any", "no", "unknown", "Not used for training. Only what billing needs is kept.", "https://www.ovhcloud.com/en/public-cloud/ai-endpoints")],
    note: "Works without a key, with two requests per minute for each address and model.",
  },
  {
    id: "nebius", name: "Nebius Token Factory", kind: "host", keyVariable: "NEBIUS_API_KEY", keyPage: "https://tokenfactory.nebius.com",
    ways: [chat("https://api.tokenfactory.nebius.com/v1")],
    checked: documented("https://docs.tokenfactory.nebius.com/api-reference/inference/create-chat-completion", "https://docs.tokenfactory.nebius.com/ai-models-inference/json"),
    terms: [terms("any", "no", "unknown", "Not used for training. Kept in Finland to speed up answers unless you switch on Zero Data Retention.", "https://docs.tokenfactory.nebius.com/legal/legal-quick-guide")],
  },
  {
    id: "novita-ai", name: "Novita AI", kind: "host", keyVariable: "NOVITA_API_KEY", keyPage: "https://novita.ai/settings/key-management",
    ways: [chat("https://api.novita.ai/openai", { efforts: {} }, NO_TOOLS)],
    checked: documented("https://novita.ai/docs/api-reference/model-apis-llm-create-chat-completion"),
    terms: [terms("any", "unknown", "unknown", "No statement of Novita about the API was found.", "https://novita.ai/docs/llms.txt")],
  },
  {
    id: "siliconflow", name: "SiliconFlow", kind: "host", keyVariable: "SILICONFLOW_API_KEY", keyPage: "https://cloud.siliconflow.com/account/ak",
    // `tool_choice`, `stream_options` and `reasoning_effort` are not documented, and neither is a schema for the answer.
    ways: [chat("https://api.siliconflow.com/v1", { usage: "unasked", efforts: {}, finish: { eos: "end" } }, { tools: false, forced: false, schema: false })],
    checked: documented("https://docs.siliconflow.com/en/api-reference/chat-completions/chat-completions"),
    terms: [terms("any", "unknown", "unknown", "The privacy policy does not mention what is sent to the API.", "https://docs.siliconflow.com/en/legals/privacy-policy")],
    note: "Cannot write: its documentation shows neither a choice of tools nor a schema for the answer. Declare `capabilities` under [models] if your model has them.",
  },
  {
    id: "ollama-cloud", name: "Ollama Cloud", kind: "host", keyVariable: "OLLAMA_API_KEY", keyPage: "https://ollama.com/settings/keys",
    ways: [chat("https://ollama.com/v1")],
    checked: documented("https://docs.ollama.com/api/openai-compatibility", "https://docs.ollama.com/cloud"),
    terms: [terms("any", "no", "unknown", "Processed to answer you, neither stored nor used for training.", "https://docs.ollama.com/cloud")],
  },

  // Gateways.
  {
    id: "openrouter", name: "OpenRouter", kind: "gateway", keyVariable: "OPENROUTER_API_KEY", keyPage: "https://openrouter.ai/settings/keys",
    // Without these two it moves a request to another host by itself, also to one that ignores the schema.
    ways: [chat("https://openrouter.ai/api/v1", { constants: { provider: { allow_fallbacks: false, require_parameters: true } } })],
    checked: documented("https://openrouter.ai/openapi.yaml", "https://openrouter.ai/docs/guides/routing/provider-selection", "https://openrouter.ai/docs/api/reference/streaming"),
    terms: [
      terms("any", "opt_in", "unknown", "OpenRouter itself stores nothing unless you opt in. The host that answers has terms of its own; your privacy settings decide whether hosts that train on prompts may be used, separately for paid and free models.", "https://openrouter.ai/docs/guides/privacy/provider-logging"),
    ],
    note: "A model whose name ends in `:free`, begins with `~` or stands for a choice, such as `openrouter/auto`, may be answered by another model. The ledger names the one that did, and it does not count as the auditor you chose.",
  },
  {
    id: "opencode", name: "OpenCode Zen", kind: "gateway", keyVariable: "OPENCODE_API_KEY", keyPage: "https://opencode.ai/auth",
    ways: [
      chat("https://opencode.ai/inference/openai/v1"),
      { provider: "openai-responses", address: "https://opencode.ai/inference/openai/v1", lets: ALL },
      { provider: "anthropic", address: "https://opencode.ai/inference/anthropic", lets: ALL },
      { provider: "gemini", address: "https://opencode.ai/inference/google/v1beta", lets: ALL },
    ],
    checked: documented("https://opencode.ai/docs/zen", "https://opencode.ai/inference/openai/v1/models"),
    terms: [
      terms("paid", "no", "unknown", "Its hosts keep nothing and do not train, with exceptions: OpenAI, Anthropic and xAI keep requests for 30 days, Google for up to 55.", "https://opencode.ai/docs/zen"),
      terms("free", "yes", "yes", "Several free models use what you send to improve the model, and some are for trial use only. They also require OpenCode itself.", "https://opencode.ai/docs/zen"),
    ],
    note: "Each model is served by one protocol only: GPT and Grok by `openai-responses`, Claude by `anthropic`, Gemini by `gemini`, most others by `openai-chat`.",
  },
  {
    id: "huggingface", name: "Hugging Face Inference Providers", kind: "gateway", keyVariable: "HF_TOKEN", keyPage: "https://huggingface.co/settings/tokens",
    ways: [chat("https://router.huggingface.co/v1")],
    checked: documented("https://huggingface.co/docs/inference-providers/tasks/chat-completion", "https://huggingface.co/docs/inference-providers/routing"),
    terms: [terms("any", "unknown", "unknown", "Hugging Face stores neither requests nor answers. The host that answers has terms of its own.", "https://huggingface.co/docs/inference-providers/security")],
    note: "It chooses the host and moves to another one after an error. Add the host to the name to prevent that, as in `openai/gpt-oss-120b:groq`.",
  },
  {
    id: "vercel", name: "Vercel AI Gateway", kind: "gateway", keyVariable: "AI_GATEWAY_API_KEY", keyPage: "https://vercel.com/docs/ai-gateway/authentication-and-byok",
    ways: [chat("https://ai-gateway.vercel.sh/v1")],
    checked: documented("https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-chat-completions", "https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-chat-completions/advanced"),
    terms: [terms("any", "unknown", "unknown", "The host that answers has terms of its own. Zero data retention and a ban on training can be switched on for a paid team.", "https://vercel.com/docs/ai-gateway/security-and-compliance/zdr")],
    note: "It may use another host for the same model. It uses another model only if a request names one, and ours never do.",
  },

  // On this machine.
  {
    id: "ollama", name: "Ollama", kind: "local", page: "https://ollama.com/download", keyVariable: null, keyPage: null, ways: [local("http://127.0.0.1:11434/v1")],
    checked: asked("https://docs.ollama.com/api/openai-compatibility", "https://docs.ollama.com/api/tags"),
    terms: [{ ...HERE, source: "https://docs.ollama.com/faq" }],
    note: "Some models in its list run in Ollama's cloud. They are marked `elsewhere`.",
  },
  {
    id: "lmstudio", name: "LM Studio", kind: "local", page: "https://lmstudio.ai/download", keyVariable: null, keyPage: null, ways: [local("http://127.0.0.1:1234/v1")],
    checked: documented("https://lmstudio.ai/docs/developer/openai-compat/chat-completions", "https://lmstudio.ai/docs/developer/openai-compat/structured-output"),
    terms: [{ ...HERE, source: "https://lmstudio.ai/docs/developer/openai-compat/chat-completions" }],
  },
  {
    id: "llamacpp", name: "llama.cpp", kind: "local", page: "https://github.com/ggml-org/llama.cpp", keyVariable: null, keyPage: null, ways: [local("http://127.0.0.1:8080/v1")],
    checked: asked("https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md"),
    terms: [{ ...HERE, source: "https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md" }],
  },
  {
    id: "vllm", name: "vLLM", kind: "local", page: "https://docs.vllm.ai/en/latest/getting_started/installation/", keyVariable: null, keyPage: null, ways: [local("http://127.0.0.1:8000/v1")],
    checked: documented("https://docs.vllm.ai/en/latest/serving/online_serving/openai_compatible_server/"),
    terms: [{ ...HERE, source: "https://docs.vllm.ai/en/latest/serving/online_serving/openai_compatible_server/" }],
  },

  // Agents. Only whether their programs are there; the drivers are in src/cli.
  {
    id: "claude-agent", name: "Claude Agent", kind: "agent", program: "claude", client: "claude-cli", signIn: "claude auth login", page: "https://code.claude.com/docs/en/setup", ways: [], keyVariable: null, keyPage: null,
    checked: documented("https://code.claude.com/docs/en/agent-sdk/overview"),
    terms: [
      terms("any", "unknown", "unknown", "The terms of your account with Anthropic apply. They differ between personal and commercial plans. Claude Code sends your account's e-mail address to Anthropic with each request; we have seen that in its requests, not on this page. The address is not kept in the project.", "https://privacy.claude.com"),
      terms("any", "unknown", "unknown", "Requests use the limits of your Claude plan, the same ones as your chats. If you have switched on usage credits there, Claude Code can go on with them when the limits are used up. Keraia then stops until you have checked the client again.", "https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-max-or-ultra-plan"),
      terms("any", "unknown", "unknown", "Whether a program may work through the Claude Agent SDK with your subscription is not settled: this page asks for an approval, and Keraia has none. In the worst case Anthropic can close your account without a refund. An API key raises no such question.", "https://code.claude.com/docs/en/agent-sdk/overview"),
    ],
  },
  {
    id: "codex", name: "Codex", kind: "agent", program: "codex", client: "codex-cli", signIn: "codex login", page: "https://developers.openai.com/codex/cli", ways: [], keyVariable: null, keyPage: null,
    checked: documented("https://developers.openai.com/codex"),
    terms: [
      terms("any", "unknown", "unknown", "The terms of your account with OpenAI apply. They differ between personal and business plans.", "https://openai.com/policies/how-your-data-is-used-to-improve-model-performance/"),
      terms("any", "unknown", "unknown", "Requests use the Codex allowance of your ChatGPT plan. After that, on Plus and Pro, Codex can go on with credits you already have. Keraia then stops until you have checked the client again.", "https://learn.chatgpt.com/docs/pricing"),
      terms("any", "unknown", "unknown", "OpenAI allows this way for programs that are local or open source, like Keraia, and not for paid or hosted services.", "https://learn.chatgpt.com/docs/app-server"),
    ],
  },
];

const BY_ID = new Map(SERVICES.map((service) => [service.id, service]));
export const serviceOf = (id: string): Service | undefined => BY_ID.get(id);
