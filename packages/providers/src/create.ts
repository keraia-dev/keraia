// SPDX-License-Identifier: AGPL-3.0-only

// From an entry under [models] in keraia.toml to a provider. Keys come only from the environment,
// by the name the configuration gives, and stay inside the provider that uses them.

import { anthropic } from "./anthropic.ts";
import { claudeCli } from "./cli/claude-cli.ts";
import { codexCli } from "./cli/codex-cli.ts";
import { ProviderConfigError, readKey } from "./failure.ts";
import { openaiChat } from "./openai-chat.ts";
import type { StreamOptions } from "./stream.ts";
import type { ModelConfig, Provider } from "./types.ts";

export interface CreateOptions extends StreamOptions {
  env?: Record<string, string | undefined>;
}

export function createProvider(config: ModelConfig, { env = process.env, ...options }: CreateOptions = {}): Provider {
  if (config.base_url !== undefined && !/^https?:$/.test(URL.parse(config.base_url)?.protocol ?? "")) throw new ProviderConfigError("base_url must begin with http:// or https://");
  switch (config.provider) {
    case "anthropic": return anthropic(config, readKey(env, config.api_key_env ?? "ANTHROPIC_API_KEY"), options);
    case "openai-chat": {
      // The key for OpenAI must not go to another endpoint just because it is set.
      const name = config.api_key_env ?? (config.base_url === undefined ? "OPENAI_API_KEY" : undefined);
      return openaiChat(config, name === undefined ? undefined : readKey(env, name), options);
    }
    case "claude-cli": return claudeCli(config, env, options);
    case "codex-cli": return codexCli(config, env, options);
    case "faux": throw new ProviderConfigError("the faux provider needs a script: call faux() in a test");
  }
}
