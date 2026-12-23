// SPDX-License-Identifier: AGPL-3.0-only

// From `service` under [models] in keraia.toml to an address, a variable, a dialect and abilities.

import type { Capabilities } from "@keraia/schema";
import { isThisComputer } from "../http.ts";
import { capabilitiesOf, isDescribed } from "../models.ts";
import type { Dialect } from "../openai-chat.ts";
import type { Effort, ModelConfig } from "../types.ts";
import { type ModelFacts, factsOf } from "./facts.ts";
import { SERVICES, type Service, type Way, serviceOf } from "./services.ts";

/** What is wrong with an entry under [models], and in which of its keys. */
export interface ConfigProblem {
  setting: "service" | "provider" | "alias" | "base_url";
  message: string;
}

/** What an adapter takes if an entry names neither an address nor a variable, as in create.ts. */
const USUAL: Partial<Record<ModelConfig["provider"], { address: string; variable: string }>> = {
  anthropic: { address: "https://api.anthropic.com", variable: "ANTHROPIC_API_KEY" },
  "openai-chat": { address: "https://api.openai.com/v1", variable: "OPENAI_API_KEY" },
  "openai-responses": { address: "https://api.openai.com/v1", variable: "OPENAI_API_KEY" },
  gemini: { address: "https://generativelanguage.googleapis.com/v1beta", variable: "GEMINI_API_KEY" },
};
/** With one of these the adapter must see no `base_url`, or it takes the vendor for a compatible server. */
const OFFICIAL: readonly string[] = Object.values(USUAL).map(({ address }) => address);

const wayOf = (service: Service, provider: string): Way | undefined => service.ways.find((way) => way.provider === provider);

export function configProblem({ provider, service: id, alias, base_url }: Pick<ModelConfig, "provider" | "service" | "alias" | "base_url">): ConfigProblem | undefined {
  if (id === undefined) return undefined;
  const service = serviceOf(id);
  if (!service) return { setting: "service", message: `there is no service ${id} in the catalogue; leave service out to use an address of your own` };
  const way = wayOf(service, provider);
  if (!way && provider !== service.client) return { setting: "provider", message: `the service ${id} is not reached by the provider ${provider}, only by ${service.client ?? service.ways.map((known) => known.provider).join(" or ")}` };
  if (!way) return base_url === undefined ? undefined : { setting: "base_url", message: `${service.name} has no address: leave base_url out` };
  if (alias !== undefined && !service.ownNames) return { setting: "alias", message: `${service.name} knows its models by their own names: leave alias out` };
  if (way.address === null) {
    if (base_url === undefined) return { setting: "base_url", message: `${service.name} gives every customer an address of their own: write yours as base_url` };
    if (!way.addressForm!.test(base_url)) return { setting: "base_url", message: `base_url is not an address of ${service.name}, and its key goes nowhere else; leave service out for another address` };
  } else if (base_url !== undefined && base_url !== way.address && service.kind !== "local") {
    return { setting: "base_url", message: `the service ${id} has its own address; leave either base_url or service out` };
  }
  return undefined;
}

/**
 * The entry with what its service says filled in; the entry's own words win. An entry without a service, or with a
 * problem (`configProblem`), comes back as it is.
 */
export function withService(config: ModelConfig): ModelConfig {
  const service = config.service === undefined || configProblem(config) ? undefined : serviceOf(config.service);
  const way = service && wayOf(service, config.provider);
  if (!service || !way) return config;
  const address = config.base_url ?? way.address!;
  const { base_url: _, ...rest } = config;
  const variable = config.api_key_env ?? service.keyVariable;
  return {
    ...rest, ...(!OFFICIAL.includes(address) && { base_url: address }), ...(variable !== null && { api_key_env: variable }),
    capabilities: { ...abilities(service, way, config), ...config.capabilities },
  };
}

/**
 * Where the requests of an entry go, and the variable that gives the key for it, whatever of this the entry leaves to
 * Keraia. For everything that tells a person or compares: `withService` leaves the adapters' own addresses out. The
 * clients of the vendors have neither, and an entry with a problem goes nowhere.
 */
export function destinationOf(config: ModelConfig): { address?: string; variable?: string } {
  if (configProblem(config)) return {};
  const { provider, base_url, api_key_env } = withService(config);
  const usual = USUAL[provider];
  const address = base_url ?? usual?.address;
  // The usual key is for the usual address only.
  const variable = api_key_env ?? (base_url === undefined ? usual?.variable : undefined);
  return { ...(address !== undefined && { address }), ...(variable !== undefined && { variable }) };
}

const GATEWAYS = new Set(SERVICES.filter(({ kind }) => kind === "gateway").flatMap(({ ways }) => ways.map(({ address }) => address)));

/** Whether the name of the model decides who gets the text: at a gateway, and where Ollama hands a model on to its cloud. */
export const passesOn = (config: ModelConfig): boolean => GATEWAYS.has(destinationOf(config).address?.replace(/\/+$/, "") ?? "") || /[:-]cloud$/.test(config.alias ?? config.model);

/** Whether the text stays on this computer, as far as the address and the name of the model can tell. */
export const endpointOf = (config: ModelConfig): "local" | "remote" => {
  const { address } = destinationOf(config);
  return address !== undefined && URL.canParse(address) && isThisComputer(new URL(address)) && !passesOn(config) ? "local" : "remote";
};

/** What the model can do according to the listing, as far as the way to it lets it through. */
function abilities(service: Service, way: Way, config: ModelConfig): Capabilities {
  // Tried or read up by hand, so it says more than the listing.
  if (isDescribed(config)) return capabilitiesOf({ provider: config.provider, model: config.model });
  // Servers on this machine hold every model to a schema, and what fits into its window shows in the token count.
  if (service.kind === "local") return { structured_output: "json_schema" };
  const facts = factsOf(service.id, config.model);
  const schema = way.provider === "anthropic" ? "anthropic_output_config" : "json_schema";
  // An unknown model gets what its service documents in general, and the small window of an undescribed one.
  if (!facts) return way.lets.schema ? { structured_output: schema } : { tools: way.lets.tools, forced_tool_choice: way.lets.forced };
  const tools = way.lets.tools && facts.tools === true;
  return {
    tools, forced_tool_choice: tools && way.lets.forced, sampling_params: facts.temperature === true,
    structured_output: !(way.lets.schema && facts.schema) ? "none" : schema,
    context_window: facts.context, max_output: longestAnswer(facts),
  };
}

/** Many hosts list the whole window here, and a request for that much leaves no room for a prompt. */
const longestAnswer = ({ context, output }: ModelFacts): number => Math.max(1, Math.min(output, Math.floor(context / 4)));

/** How the server of this entry spells the protocol. The efforts are those of the model, where they are known. */
export function dialectOf(config: ModelConfig): Dialect | undefined {
  const service = config.service === undefined ? undefined : serviceOf(config.service);
  const way = service && wayOf(service, config.provider);
  if (!way) return undefined;
  const known = factsOf(service.id, config.model)?.efforts;
  const words = way.dialect?.efforts;
  if (!known) return way.dialect ?? {};
  return { ...way.dialect, efforts: Object.fromEntries(known.filter((effort) => !words || words[effort]).map((effort): [Effort, string] => [effort, words?.[effort] ?? effort])) };
}

/** Protocols by the package that models.dev names for a model. */
const SPOKEN: Readonly<Record<string, ModelConfig["provider"]>> = { "@ai-sdk/anthropic": "anthropic", "@ai-sdk/openai": "openai-responses", "@ai-sdk/google": "gemini" };

/** The protocol to write into an entry for this model: some services serve each model through one only. `undefined`: through none that we have. */
export function providerFor(id: string, model: string): ModelConfig["provider"] | undefined {
  const { ways = [], client } = serviceOf(id) ?? {};
  if (client) return client;
  const spoken = SPOKEN[factsOf(id, model)?.by ?? ""];
  if (ways.some(({ provider }) => provider === spoken)) return spoken;
  // The first way is the usual one, but no other protocol stands in for that of Claude.
  return spoken === "anthropic" ? undefined : ways[0]?.provider;
}

/** Whether a request may go out without a key. */
export const needsNoKey = (id: string | undefined): boolean => { const service = id === undefined ? undefined : serviceOf(id); return service?.keyOptional === true; };
