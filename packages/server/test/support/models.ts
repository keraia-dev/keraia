// SPDX-License-Identifier: AGPL-3.0-only

import { type FauxOptions, type FauxProvider, type FauxScript, faux } from "@keraia/providers";
import type { Models } from "../../src/ports/index.ts";
import { type Hold, StepControl } from "./steps.ts";

export interface ScriptedModels extends Models {
  /** What the model has been sent, attempt by attempt. */
  requests(name: string): FauxProvider["requests"];
  /** Stops the next attempt of this model before anything is sent. */
  hold(name: string): Hold;
}

/** The models of a project, by their name under `[models]`, each with a script instead of a provider. Give it to the server as `parts.outside.models`. */
export function scriptedModels(scripts: Readonly<Record<string, FauxScript | { script: FauxScript; options: FauxOptions }>>): ScriptedModels {
  const steps = new StepControl();
  const providers = new Map(Object.entries(scripts).map(([name, entry]) => [name, "script" in entry ? faux(entry.script, entry.options) : faux(entry)]));
  const provider = (name: string): FauxProvider => {
    const found = providers.get(name);
    if (!found) throw new Error(`the test has no script for the model ${name}`);
    return found;
  };
  return {
    open(name) {
      const model = provider(name);
      return {
        ...model,
        async *stream(request, signal) {
          await steps.reach(name);
          yield* model.stream(request, signal);
        },
      };
    },
    requests: (name) => provider(name).requests,
    hold: (name) => steps.hold(name),
  };
}
