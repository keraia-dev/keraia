// SPDX-License-Identifier: AGPL-3.0-only

// Which variables the providers read for their keys, asked from the providers themselves, for every kind that the schema
// knows and every service of the catalogue. A new kind or service is here at once, so nobody can forget it where keys are named (START-18) or hidden (HTTP-11).

import assert from "node:assert/strict";
import { parseConfig } from "@keraia/kernel/project";
import { ProviderConfigError, SERVICES, createProvider } from "@keraia/providers";
import { ProjectConfig } from "@keraia/schema";

/** The clients of the vendors, which have a login of their own, and the scripted one. */
const WITHOUT_KEY: readonly string[] = ["claude-cli", "codex-cli", "faux"];

const { patternProperties } = ProjectConfig.properties.models as unknown as { patternProperties: Record<string, { properties: { provider: { anyOf: { const: string }[] } } }> };
const KINDS = Object.values(patternProperties)[0]!.properties.provider.anyOf.map((kind) => kind.const);

export function keysOfProviders(): { what: string; config: ProjectConfig; names: string[] }[] {
  const kinds = KINDS.filter((kind) => !WITHOUT_KEY.includes(kind)).flatMap((provider) => [{}, { base_url: "https://models.example.org" }, { api_key_env: "MY_KEY" }].map((more) => ({ provider, ...more })));
  const services = SERVICES.filter(({ keyVariable }) => keyVariable !== null).flatMap(({ id: service, ways }) => ways.flatMap(({ provider, address }) => [{}, { api_key_env: "MY_KEY" }].map((more) => ({ provider, service, ...(address === null && { base_url: "https://my-lab.openai.azure.com/openai/v1" }), ...more }))));
  return [...kinds, ...services].map(({ provider, ...more }) => {
    const what = `${provider} ${JSON.stringify(more)}`;
    const config = parseConfig({ project: { name: "x" }, models: { gen: { provider, model: "m", ...more } } });
    const names: string[] = [];
    const env = new Proxy({}, { get: (_, name) => { names.push(String(name)); return "a-key-of-the-right-form"; } });
    try {
      createProvider(config.models["gen"]!, { env });
    } catch (error) {
      // Some take no address.
      if (!(error instanceof ProviderConfigError && error.setting === "base_url")) throw error;
    }
    assert.ok(names.length > 0 || "base_url" in more, `${what} reads no key`);
    return { what, config, names };
  });
}
