// SPDX-License-Identifier: AGPL-3.0-only

import { isAbsolute, normalize } from "node:path";
import { type Label, Policy, ProjectConfig, RecordedConfig, assertValid } from "@keraia/schema";
import { classifyAddress } from "../net/index.ts";

/** The file is well formed but contradicts itself. Wrong shapes are `SchemaError`s. */
export class SettingsError extends Error {
  override readonly name = "SettingsError";
}

const DEFAULT_CONFIG = {
  project: { language: "en" },
  models: {},
  roles: { generator: "none", extractor: "none", checker: "none", auditor: "none" },
  sources: {
    registries: ["openalex", "arxiv", "dblp", "crossref"],
    contact_email: "", openalex_api_key_env: "OPENALEX_API_KEY", s2_api_key_env: "S2_API_KEY",
    library: ["library/"], zotero: { enabled: false, collection: "" },
  },
  tools: { shell: true, workspace: true, web_read: true, web_search: true },
  web: { search: "none", searxng_url: "", brave_api_key_env: "BRAVE_API_KEY", confirm_queries: false },
  human: { display_name: "" },
};

const DEFAULT_POLICY = {
  support: { allow_abstract_support: false, max_attempts_per_line: 3, same_family_auditor: "allow_marked", minicheck: { pass_at: "0.65", fail_at: "0.35" } },
  probes: { min: 10, fraction: "0.10", min_catch_rate: "0.80" },
  human: { sample_size: 30, sign_plan: false },
  release: {
    max_quote_chars: 300, max_quoted_chars_per_source: 2000,
    full_snapshot_licenses: ["CC-BY-4.0", "CC-BY-SA-4.0", "CC-BY-3.0", "CC0-1.0", "public-domain"],
  },
  numbers: { glossary: [] },
};

/** Validates a parsed `keraia.toml`. The kernel never sees the file format, only the object. */
export function parseConfig(raw: unknown): ProjectConfig {
  const config = withDefaults(DEFAULT_CONFIG, raw);
  assertValid(ProjectConfig, config, "keraia.toml");
  for (const [role, name] of Object.entries(config.roles)) {
    const builtin = name === "none" || (name === "minicheck" && (role === "checker" || role === "auditor"));
    if (!builtin && !Object.hasOwn(config.models, name)) throw new SettingsError(`keraia.toml: roles.${role} names ${JSON.stringify(name)}, which is not in [models]`);
  }
  for (const [name, { base_url }] of Object.entries(config.models)) {
    if (base_url !== undefined && !URL.canParse(base_url)) throw new SettingsError(`keraia.toml: models.${name}.base_url is not a URL`);
  }
  return config;
}

/** Validates a parsed `policy.toml`. Keys the schema does not know are refused, so nothing can be "switched off" by name. */
export function parsePolicy(raw: unknown): Policy {
  const policy = withDefaults(DEFAULT_POLICY, raw);
  assertValid(Policy, policy, "policy.toml");
  const { pass_at, fail_at } = policy.support.minicheck;
  if (Number(pass_at) <= Number(fail_at)) throw new SettingsError("policy.toml: support.minicheck.pass_at must be greater than fail_at");
  return policy;
}

/**
 * The configuration as the ledger may see it. Built field by field from what is public, so a
 * field added to the schema stays out until somebody decides otherwise here.
 *
 * `endpointOf` says whether a model runs on this computer. By default the address decides; whoever knows the services
 * that an entry can name instead of an address passes a function that knows them, too.
 */
export function recordedConfig(config: ProjectConfig, endpointOf: (model: ProjectConfig["models"][string]) => "local" | "remote" = ({ base_url }) => endpointClass(base_url)): RecordedConfig {
  const recorded: RecordedConfig = {
    project: config.project,
    models: Object.fromEntries(Object.entries(config.models).map(([name, entry]) => {
      const { provider, service, model, family, capabilities, price } = entry;
      return [name, {
        provider, model, endpoint: endpointOf(entry), ...(service !== undefined && { service }),
        ...(family !== undefined && { family }), ...(capabilities && { capabilities }), ...(price && { price }),
      }];
    })),
    roles: withoutNobody(config.roles),
    sources: {
      registries: config.sources.registries,
      contact: config.sources.contact_email !== "",
      library: config.sources.library.map((folder) => (isInside(folder) ? folder : "external")),
      zotero: { enabled: config.sources.zotero.enabled },
    },
    tools: config.tools,
    web: { search: config.web.search, confirm_queries: config.web.confirm_queries },
    human: config.human,
  };
  assertValid(RecordedConfig, recorded, "recorded configuration");
  return recorded;
}

/** A colleague of `none` is one that was never named. With one form for both, a session does not seem to have other settings than before. */
const withoutNobody = ({ colleague, ...roles }: ProjectConfig["roles"]): ProjectConfig["roles"] => ({ ...roles, ...(colleague !== undefined && colleague !== "none" && { colleague }) });

export interface ReleaseRules {
  readonly signRelease: true;
  readonly signInferences: true;
  /** Authorial claims with the flag `digits` are signed one by one. */
  readonly signDigits: true;
  readonly signPlan: boolean;
  readonly sandbox: true;
  readonly allowPending: false;
  readonly includedLabels: readonly Label[];
  readonly sampleSize: number;
  readonly metadataSupport: false;
  readonly abstractSupport: boolean;
  readonly forbidSameFamilyAuditor: boolean;
}

/** What a release requires: the floor built into the kernel, raised where the policy asks for more (spec 6.8). */
export function releaseRules(policy: Policy): ReleaseRules {
  return Object.freeze({
    signRelease: true,
    signInferences: true,
    signDigits: true,
    signPlan: policy.human.sign_plan,
    sandbox: true,
    allowPending: false,
    includedLabels: Object.freeze(["verified", "authorial", "accepted_unverified"] as const),
    sampleSize: Math.max(1, policy.human.sample_size),
    metadataSupport: false,
    abstractSupport: policy.support.allow_abstract_support,
    forbidSameFamilyAuditor: policy.support.same_family_auditor === "forbid",
  });
}

/** Fills in missing keys of nested tables. Lists and values are replaced as a whole. */
function withDefaults(defaults: object, given: unknown): unknown {
  if (!isTable(given)) return given;
  const known = Object.entries(defaults).map(([key, value]): [string, unknown] => [key, !Object.hasOwn(given, key) ? value : isTable(value) ? withDefaults(value, given[key]) : given[key]]);
  // fromEntries defines own properties, so a key like __proto__ stays a visible, refused key.
  return Object.fromEntries([...known, ...Object.entries(given).filter(([key]) => !Object.hasOwn(defaults, key))]);
}

const isTable = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const isInside = (folder: string): boolean => !isAbsolute(folder) && !folder.startsWith("~") && !normalize(folder).startsWith("..");

function endpointClass(baseUrl: string | undefined): "local" | "remote" {
  if (baseUrl === undefined) return "remote";
  const { protocol, hostname } = new URL(baseUrl);
  const host = hostname.replace(/^\[(.*)\]$/, "$1");
  return protocol === "unix:" || host === "localhost" || host.endsWith(".localhost") || classifyAddress(host) === "loopback" ? "local" : "remote";
}
