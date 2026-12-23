// SPDX-License-Identifier: AGPL-3.0-only

// Codex for people with a ChatGPT subscription (spec 7.6): the installed client with the sign-in the person has made in it,
// which this package neither asks for nor reads. How the client is started, watched and read is in codex-app.ts. A request
// with tools goes to a conversation that the client keeps in step with our loop; one without is a question of its own.

import { asPrompt } from "../envelope.ts";
import { ProviderConfigError } from "../failure.ts";
import { type Adapter, type StreamOptions, defineProvider } from "../stream.ts";
import { systemTime } from "../time.ts";
import type { ModelConfig, Provider } from "../types.ts";
import { askCodex, hiddenAddresses, openCodex } from "./codex-app.ts";
import type { Confinement } from "./confine.ts";
import { type ConverseOptions, converse } from "./conversation.ts";
import type { Env } from "./process.ts";

/** Conversations are threads of one process, so more of them may wait than with a process for each. */
const MOST_OPEN = 16;
const threads: ConverseOptions["among"] = new Set();

export function codexCli(config: ModelConfig, env: Env, { confinement = {}, ...options }: StreamOptions & { confinement?: Confinement } = {}): Provider {
  if (config.base_url !== undefined || config.api_key_env !== undefined) throw new ProviderConfigError("codex-cli uses the login of the installed client: leave base_url and api_key_env out", config.base_url === undefined ? "api_key_env" : "base_url");
  /** The table knows the model at the API; the client knows it with a plan, where it can have less. Only a person can say that it is more. */
  const window = (tokens: number) => {
    if (config.capabilities?.context_window === undefined && tokens < provider.capabilities.context_window) provider.capabilities.context_window = tokens;
  };
  const agent: Adapter = converse(openCodex(config, env, confinement, window), { time: options.time ?? systemTime, mostOpen: MOST_OPEN, among: threads });
  const provider = defineProvider(config, (request, signal, alive) => (request.tools.length > 0
    ? agent(request, signal, alive)
    : askCodex(config, env, confinement, { system: request.system, prompt: asPrompt(request.messages), schema: request.output?.schema, effort: request.effort }, window, signal, alive)), { ...options, hidden: hiddenAddresses });
  return provider;
}
