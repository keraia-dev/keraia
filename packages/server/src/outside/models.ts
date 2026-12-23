// SPDX-License-Identifier: AGPL-3.0-only

import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { type Provider, ProviderConfigError, createProvider, destinationOf } from "@keraia/providers";
import type { ProjectConfig } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { Models } from "../ports/index.ts";
import type { Surroundings } from "./index.ts";

type Model = ProjectConfig["models"][string];

/** The models of keraia.toml. Keys come from the environment only, when a model is used for the first time, and stay inside its provider. */
export function createModels({ site, clock, socket }: Pick<Surroundings, "site" | "clock" | "socket">, env: NodeJS.ProcessEnv = process.env): Models {
  /** By what an entry says, not by its name: a person can put another entry under the same name while the server runs. */
  const opened = new Map<string, Provider>();
  // The clients of the vendors are programs that run here. They reach neither the project, nor our socket and its token, nor what this machine remembers.
  const confinement = { protect: [site.root, dirname(socket), stateFolder(process.env)] };

  const entry = (name: string): Model => {
    const { models } = site.config;
    if (!Object.hasOwn(models, name)) throw refuse("not_configured", { setting: `models.${name}` });
    return models[name]!;
  };
  return {
    open(name) {
      const model = entry(name);
      const content = JSON.stringify(model);
      let provider = opened.get(content);
      if (provider) return provider;
      try {
        provider = createProvider(model, { env, time: clock, confinement });
      } catch (error) {
        // The message may name a variable of this machine, and a client shows what we answer.
        if (error instanceof ProviderConfigError) throw refuse("not_configured", { setting: `models.${name}.${error.setting}` });
        throw error;
      }
      opened.set(content, provider);
      return provider;
    },
    /** The first model in the file with the same address and key. It decides about limits and pauses only: whether two models are independent is a matter of their families. */
    account(name) {
      const key = accountOf(entry(name));
      const { models } = site.config;
      return Object.keys(models).find((other) => accountOf(models[other]!) === key)!;
    },
  };
}

function accountOf(model: Model): string {
  const { address, variable } = destinationOf(model);
  return JSON.stringify([model.provider, model.service, address, variable]);
}

/** Where START keeps its register, for this process whatever `env` a test gives. MODEL-08 finds out if the two do not mean the same folder. */
function stateFolder({ XDG_STATE_HOME: state }: NodeJS.ProcessEnv): string {
  return join(state !== undefined && isAbsolute(state) ? state : join(homedir(), ".local/state"), "keraia");
}
