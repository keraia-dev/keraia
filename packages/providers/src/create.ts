// SPDX-License-Identifier: AGPL-3.0-only

// From an entry under [models] in keraia.toml to a provider. Keys come only from the environment,
// by the name the configuration gives, and stay inside the provider that uses them.

import { anthropic } from "./anthropic.ts";
import { configProblem, dialectOf, needsNoKey, withService } from "./catalog/resolve.ts";
import { claudeCli } from "./cli/claude-cli.ts";
import { codexCli } from "./cli/codex-cli.ts";
import type { Confinement } from "./cli/confine.ts";
import { ProviderConfigError, readKey } from "./failure.ts";
import { openaiChat } from "./openai-chat.ts";
import { gemini } from "./protocols/gemini.ts";
import { openaiResponses } from "./protocols/openai-responses.ts";
import type { StreamOptions } from "./stream.ts";
import type { ModelConfig, Provider } from "./types.ts";

export interface CreateOptions extends StreamOptions {
  env?: Record<string, string | undefined>;
  /** For the clients of the vendors: what they must never reach. */
  confinement?: Confinement;
}

export function createProvider(written: ModelConfig, { env = process.env, confinement, ...options }: CreateOptions = {}): Provider {
  const problem = configProblem(written);
  if (problem) throw new ProviderConfigError(problem.message, problem.setting);
  const config = withService(written);
  if (config.alias !== undefined && config.provider.endsWith("-cli")) throw new ProviderConfigError(`${config.provider} knows a model only by its own name: leave alias out`, "alias");
  if (config.base_url !== undefined && !/^https?:$/.test(URL.parse(config.base_url)?.protocol ?? "")) throw new ProviderConfigError("base_url must begin with http:// or https://", "base_url");
  switch (config.provider) {
    // A vendor's key must not go to another endpoint just because it is set.
    case "anthropic": {
      const name = config.api_key_env ?? (config.base_url === undefined ? "ANTHROPIC_API_KEY" : undefined);
      return anthropic(config, name === undefined ? undefined : readKey(env, name), options);
    }
    case "openai-chat": {
      const name = config.api_key_env ?? (config.base_url === undefined ? "OPENAI_API_KEY" : undefined);
      const without = needsNoKey(config.service) && name !== undefined && !env[name];
      return openaiChat(config, name === undefined || without ? undefined : readKey(env, name), options, dialectOf(config));
    }
    case "openai-responses":
    case "gemini": {
      const official = config.provider === "gemini" ? "GEMINI_API_KEY" : "OPENAI_API_KEY";
      const name = config.api_key_env ?? (config.base_url === undefined ? official : undefined);
      const key = name === undefined ? undefined : readKey(env, name);
      return config.provider === "gemini" ? gemini(config, key, options) : openaiResponses(config, key, options);
    }
    case "claude-cli": return claudeCli(config, env, { ...options, ...(confinement && { confinement }) });
    case "codex-cli": return codexCli(config, env, { ...options, ...(confinement && { confinement }) });
    case "faux": throw new ProviderConfigError("the faux provider needs a script: call faux() in a test");
  }
}
