// SPDX-License-Identifier: AGPL-3.0-only

// What Keraia says to a person who chooses models: whether one suits a role, which auditor it would take, and what went
// wrong. Only words. Nothing here changes a choice, and nothing in the product may do it on the strength of this.

import { capabilitiesOf, familyOf, isDescribed } from "../models.ts";
import type { ModelConfig, ProviderFailure } from "../types.ts";
import type { Availability } from "./available.ts";
import { factsOf, modelsOf } from "./facts.ts";
import { withService } from "./resolve.ts";
import { serviceOf } from "./services.ts";

export type Role = "generator" | "colleague" | "extractor" | "checker" | "auditor";
export type Weakness = "no_tools" | "no_structured_output" | "small_context" | "unknown_model";
export interface Fit { fit: "yes" | "weak" | "no"; reason?: Weakness | "terms_forbid" }

export interface Abilities {
  tools: boolean;
  /** schema: the server enforces it. tool: through one forced call. prompt: only asked for. Our own check follows in any case. */
  structuredOutput: "schema" | "tool" | "prompt";
}

/** Prompts of a session hold sources, so less than this gets in the way. */
const COMFORTABLE_WINDOW = 32_000;

export function abilitiesOf(config: ModelConfig): Abilities {
  const { tools, structured_output, forced_tool_choice } = capabilitiesOf(withService(config));
  return { tools, structuredOutput: structured_output !== "none" ? "schema" : tools && forced_tool_choice ? "tool" : "prompt" };
}

/** Whether anybody has said what the model can do: a table of ours, the listing, or the person. */
const isKnown = (config: ModelConfig): boolean => isDescribed(config) || config.capabilities !== undefined || (config.service !== undefined && factsOf(config.service, config.model) !== undefined);

/** These work with our tools; the others answer one question at a time. */
const usesTools = (role: Role): boolean => role === "generator" || role === "colleague";

export function fitOf(role: Role, config: ModelConfig): Fit {
  if (config.service !== undefined && serviceOf(config.service)?.forbids?.includes(role)) return { fit: "no", reason: "terms_forbid" };
  const { tools, structuredOutput } = abilitiesOf(config);
  // Calls can be written into an answer that the server holds to a schema (envelope.ts), but not into a mere request for one.
  if (usesTools(role) && !tools && structuredOutput !== "schema") return { fit: "no", reason: "no_tools" };
  if (!isKnown(config)) return { fit: "weak", reason: "unknown_model" };
  if (!usesTools(role) && structuredOutput === "prompt") return { fit: "weak", reason: "no_structured_output" };
  if (capabilitiesOf(withService(config)).context_window < COMFORTABLE_WINDOW) return { fit: "weak", reason: "small_context" };
  return { fit: "yes" };
}

/** `undefined`: at least one family is unknown, so nobody can say. */
export function sameFamily(a: ModelConfig, b: ModelConfig): boolean | undefined {
  const [first, second] = [a, b].map(({ model, family }) => { const shown = familyOf(model); return shown === "unknown" ? family ?? shown : shown; });
  return first === "unknown" || second === "unknown" ? undefined : first === second;
}

/**
 * The owner's decision of that day. How well it finds mistakes has not been measured yet. The only place with this name.
 * Through Google's own protocol, because only there a request can forbid Google to store it.
 */
export const DEFAULT_AUDITOR = { service: "google", provider: "gemini", model: "gemini-helium", decided: "2026-12-23" } as const;

type Candidate = { service: string; provider: ModelConfig["provider"]; model: string };
/** The default, the same model through a gateway, then one model of each further family, at last through the clients of the vendors. No order of quality. */
const AUDITORS: readonly Candidate[] = [
  DEFAULT_AUDITOR,
  { service: "openrouter", provider: "openai-chat", model: "google/gemini-helium" }, { service: "vercel", provider: "openai-chat", model: "google/gemini-helium" }, { service: "opencode", provider: "gemini", model: "gemini-helium" },
  { service: "anthropic", provider: "anthropic", model: "claude-sonnet-5-6" }, { service: "openai", provider: "openai-responses", model: "gpt-6-luna" }, { service: "mistral", provider: "openai-responses", model: "mistral-large-4" },
  { service: "openrouter", provider: "openai-chat", model: "anthropic/claude-sonnet-5.6" }, { service: "groq", provider: "openai-chat", model: "openai/gpt-oss-120b" },
  { service: "codex", provider: "codex-cli", model: "gpt-6.2-sol" }, { service: "claude-agent", provider: "claude-cli", model: "claude-sonnet-5-6" },
];

export interface Recommendation extends Candidate {
  role: "auditor";
  reason: "default_auditor" | "other_family";
  message: string;
}

/**
 * An auditor for what this writer writes, and `others` who take part. First somebody who is ready, then the client of a
 * vendor that is installed and that nobody has asked yet, and only then somebody who needs a key first. A suggestion:
 * whoever shows it leaves the choice as it is until the person changes it.
 */
export function recommendAuditor(writer: ModelConfig, found: readonly Availability[], others: readonly ModelConfig[] = []): Recommendation {
  const candidates = AUDITORS.filter(({ service: _, ...candidate }) => [writer, ...others].every((one) => sameFamily(one, candidate as ModelConfig) === false || sameFamily(one, one) === undefined));
  const isIn = (state: Availability["state"]) => ({ service }: Candidate) => found.some((entry) => entry.service === service && entry.state === state);
  const isAgent = ({ service }: Candidate) => serviceOf(service)!.kind === "agent";
  const [isReady, isUnchecked] = [isIn("ready"), isIn("not_checked")];
  const chosen = candidates.find(isReady) ?? candidates.find((one) => isAgent(one) && isUnchecked(one)) ?? candidates[0] ?? DEFAULT_AUDITOR;
  const { service, provider, model } = chosen;
  const { name, keyVariable, terms } = serviceOf(service)!;
  const isDefault = familyOf(model) === familyOf(DEFAULT_AUDITOR.model);
  const free = terms.find(({ plan, training }) => plan === "free" && training === "yes");
  const message = [
    isDefault ? `${model} at ${name} is the default auditor: a low price, and another family than the writer, so the two are less likely to share a mistake.` : `The default auditor is of the same family as the writer, so ${model} at ${name} is suggested: a model of another family is less likely to share its mistakes.`,
    "How well it finds errors has not been measured yet.",
    ...(free ? [`On the free plan, what you send may be used for training${free.humanReview === "yes" ? " and read by people" : ""}: use a paid key for unpublished text.`] : []),
    ...(isAgent(chosen) ? ["It uses the limits of your plan."] : []),
    ...(isReady(chosen) ? [] : [isAgent(chosen) ? `${name} is installed, and nobody has checked yet whether somebody is signed in: do that first.` : `It needs a key in ${keyVariable}.`]),
  ].join(" ");
  return { role: "auditor", service, provider, model, reason: isDefault ? "default_auditor" : "other_family", message };
}

export type Problem = Weakness | "key_missing" | "key_refused" | "no_credit" | "model_unknown" | "same_family" | "address_missing" | "not_running" | "no_answer" | "not_installed";

const UNKNOWN_MODEL_CODE = /^(model_not_found|model_not_available|model_deprecated|unknown_model|invalid_model)$/;
const UNKNOWN_MODEL_WORDS = /\bmodel\b[^.]*\b(not found|does not exist|is not available)\b|\bunknown model\b|\bnot a valid model\b/i;
const REFUSED_KEY_WORDS = /\bapi key (not valid|invalid|expired)|\b(invalid|incorrect) api key\b/i;

/** What a failure means for the person who chose the model, if it is something that only they can mend. */
export function problemOf({ kind, status, detail }: ProviderFailure, { service }: Pick<ModelConfig, "service">): "key_refused" | "no_credit" | "model_unknown" | undefined {
  // The detail begins with the status and the code of the service (failure.ts).
  const code = /^HTTP \d+ (\S+):/.exec(detail)?.[1];
  const codes = service === undefined ? undefined : serviceOf(service)?.codes;
  if (code !== undefined && codes && Object.hasOwn(codes, code)) return codes[code];
  if (kind === "quota") return "no_credit";
  if (kind === "auth" || (kind === "invalid_request" && REFUSED_KEY_WORDS.test(detail))) return "key_refused";
  if (kind === "invalid_request" && ((code !== undefined && UNKNOWN_MODEL_CODE.test(code)) || UNKNOWN_MODEL_WORDS.test(detail) || status === 404)) return "model_unknown";
  return undefined;
}

const UNCHANGED = "Keraia used no other model, account or key instead.";

/** One plain message: what is wrong, and what the person can do. It names a variable, never a value, and no address of the person's own. */
export function tell(problem: Problem, config: ModelConfig): string {
  const service = config.service === undefined ? undefined : serviceOf(config.service);
  const who = service?.name ?? "The server at your own address";
  const { model } = config;
  const variable = withService(config).api_key_env ?? service?.keyVariable ?? "the variable named in api_key_env";
  const where = service?.keyPage ? ` You get a key at ${service.keyPage}.` : "";
  switch (problem) {
    case "key_missing": return `${who} needs a key, and ${variable} is not set or does not hold one.${where} Set the variable and start Keraia again.`;
    case "key_refused": return `${who} did not accept the key in ${variable}. Check that it is complete, still valid and allowed to use ${model}.${where} ${UNCHANGED}`;
    case "no_credit": return `${who} says that the credit or the limit of this account is used up. Add credit there, or choose another model. ${UNCHANGED}`;
    case "model_unknown": return service?.id === "ollama" ? `Ollama does not have the model ${model}. Get it with \`ollama pull ${model}\`, or choose one that it has. ${UNCHANGED}` : `${who} does not know the model ${model}, or your account may not use it.${examples(service?.id)} ${UNCHANGED}`;
    case "no_tools": return `${model} cannot write here: as far as is known it can neither call tools nor hold to a schema. If it can, declare its capabilities under [models] in keraia.toml.`;
    case "no_structured_output": return `Nothing holds ${model} to the shape of an answer; it is only asked for it. Keraia checks every answer, so expect more of them to be thrown away.`;
    case "small_context": return `${model} takes only ${capabilitiesOf(withService(config)).context_window} tokens at once, so long sources may not fit.`;
    case "unknown_model": return `Nothing is known about ${model}, so Keraia assumes little: a small window and short answers. Declare its capabilities under [models] in keraia.toml if you know them.`;
    case "same_family": return `${model} belongs to the same family as the writer, so both may make the same mistake. An auditor of another family is the better check.`;
    case "address_missing": return `${who} gives every customer an address of their own. Write yours as base_url under [models] in keraia.toml.`;
    case "not_running": return `${who} does not answer on this machine. Start it, or write its address as base_url if it listens somewhere else.`;
    case "no_answer": return `${who} takes the connection but does not answer. It may be loading a model; try again in a moment.`;
    case "not_installed": return `The program of ${who} was not found on this machine. Install it, or choose another way to reach a model.`;
  }
}

function examples(service: string | undefined): string {
  const some = service === undefined ? [] : Object.keys(modelsOf(service)).slice(0, 3);
  return some.length === 0 ? "" : ` Some that it has: ${some.join(", ")}.`;
}
