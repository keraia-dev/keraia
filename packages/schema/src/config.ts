// SPDX-License-Identifier: AGPL-3.0-only

// Shapes of keraia.toml and policy.toml after parsing and defaulting, and of the
// configuration that may be recorded. Keys are snake_case, as people write them in TOML.

import { type Static, Type } from "@sinclair/typebox";
import { AlgorithmId, Count, DecimalString, Dict, OneOf, Probability, RegistryName, Strict, Text } from "./primitives.ts";

const Positive = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const Name = "^[A-Za-z0-9_-]+$";

/**
 * Marks a field whose value must never reach the ledger, a blob or a bundle.
 * `recordedConfig` in the kernel drops these; a test fills every marked field and looks for leaks.
 */
const Private = <T extends object>(schema: T): T => ({ ...schema, "x-keraia-private": true });

/** Model capabilities are data about a model, not about a provider (spec 7.6). */
export const Capabilities = Strict({
  tools: Type.Optional(Type.Boolean()),
  strict_tools: Type.Optional(Type.Boolean()),
  structured_output: Type.Optional(OneOf("anthropic_output_config", "json_schema", "none")),
  forced_tool_choice: Type.Optional(Type.Boolean()),
  sampling_params: Type.Optional(Type.Boolean()),
  logprobs: Type.Optional(Type.Boolean()),
  prompt_cache: Type.Optional(Type.Boolean()),
  /** The model takes `thinking: adaptive` (Anthropic). */
  adaptive_thinking: Type.Optional(Type.Boolean()),
  context_window: Type.Optional(Positive),
  max_output: Type.Optional(Positive),
});
export type Capabilities = Static<typeof Capabilities>;

const modelFields = {
  provider: OneOf("anthropic", "openai-chat", "openai-responses", "gemini", "claude-cli", "codex-cli", "faux"),
  /** An entry of the catalogue of @keraia/providers, such as `openrouter`. It gives the address, the variable of the key and what the model can do. */
  service: Type.Optional(Type.String({ pattern: "^[a-z0-9][a-z0-9-]{0,63}$" })),
  model: Text,
  family: Type.Optional(Text),
  capabilities: Type.Optional(Capabilities),
  /** Price per million tokens in USD, for cost accounting only. */
  price: Type.Optional(Strict({ input: DecimalString, output: DecimalString })),
};

/**
 * The name under which the service knows the model, where its customers make that name: a deployment, an inference profile.
 * It is only sent. The answer has to name `model`. Private like an address: such a name may hold the number of an account.
 */
const ModelAlias = Text;

const Seconds = Type.Integer({ minimum: 1, maximum: 86_400 });
/** How long a response may be silent: before its first byte, and between two bytes. For slow local models. No answer depends on it, so it is not recorded. */
const Timeouts = Strict({ first_byte_s: Type.Optional(Seconds), gap_s: Type.Optional(Seconds) });

const Project = Strict({ name: Text, language: Type.String({ pattern: "^[a-z]{2,3}(-[A-Z]{2})?$" }) });

/** Values are names from `[models]`; `checker` and `auditor` may also be `minicheck`, and any role may be `none`. Without `colleague` nobody can be asked: absent means `none`. */
const Roles = Strict({ generator: Text, colleague: Type.Optional(Text), extractor: Text, checker: Text, auditor: Text });

const Tools = Strict({ shell: Type.Boolean(), workspace: Type.Boolean(), web_read: Type.Boolean(), web_search: Type.Boolean() });

export const ProjectConfig = Strict({
  project: Project,
  models: Dict(Name, Strict({ ...modelFields, alias: Type.Optional(Private(ModelAlias)), base_url: Type.Optional(Private(Text)), api_key_env: Type.Optional(Private(Text)), timeouts: Type.Optional(Timeouts) })),
  roles: Roles,
  sources: Strict({
    registries: Type.Array(RegistryName, { uniqueItems: true }),
    contact_email: Private(Type.String()),
    openalex_api_key_env: Private(Type.String()),
    s2_api_key_env: Private(Type.String()),
    library: Type.Array(Text),
    zotero: Strict({ enabled: Type.Boolean(), collection: Private(Type.String()) }),
  }),
  tools: Tools,
  web: Strict({
    search: OneOf("none", "searxng", "brave"),
    searxng_url: Private(Type.String()),
    brave_api_key_env: Private(Type.String()),
    confirm_queries: Type.Boolean(),
  }),
  human: Strict({ display_name: Type.String() }),
});
export type ProjectConfig = Static<typeof ProjectConfig>;

/** The configuration as `config.recorded` and bundles see it: no private field exists in this shape. */
export const RecordedConfig = Strict({
  project: Project,
  models: Dict(Name, Strict({ ...modelFields, endpoint: OneOf("local", "remote") })),
  roles: Roles,
  sources: Strict({
    registries: Type.Array(RegistryName, { uniqueItems: true }),
    /** Whether an address was configured: it decides if Unpaywall is asked. The address itself is private. */
    contact: Type.Boolean(),
    /** Project-relative folders as written; a folder outside the project is recorded as `external`. */
    library: Type.Array(Text),
    zotero: Strict({ enabled: Type.Boolean() }),
  }),
  tools: Tools,
  web: Strict({ search: OneOf("none", "searxng", "brave"), confirm_queries: Type.Boolean() }),
  human: Strict({ display_name: Type.String() }),
});
export type RecordedConfig = Static<typeof RecordedConfig>;

export const Policy = Strict({
  schema: Type.Literal("keraia/policy@1"),
  support: Strict({
    allow_abstract_support: Type.Boolean(),
    max_attempts_per_line: Positive,
    same_family_auditor: OneOf("forbid", "allow_marked"),
    minicheck: Strict({ pass_at: Probability, fail_at: Probability }),
  }),
  probes: Strict({ min: Count, fraction: Probability, min_catch_rate: Probability }),
  human: Strict({ sample_size: Count, sign_plan: Type.Boolean() }),
  release: Strict({
    max_quote_chars: Positive,
    max_quoted_chars_per_source: Positive,
    full_snapshot_licenses: Type.Array(Text, { uniqueItems: true }),
  }),
  numbers: Strict({ glossary: Type.Array(Text, { uniqueItems: true }) }),
});
export type Policy = Static<typeof Policy>;

/** Versions of every algorithm a result depends on, for example `{ "label": "label@1" }`. */
export const Algorithms = Dict("^[A-Za-z][A-Za-z0-9._-]*$", AlgorithmId);
export type Algorithms = Static<typeof Algorithms>;
