// SPDX-License-Identifier: AGPL-3.0-only

// Two models in one project (docs/agents/design.md, section 5). There are two ways to a conversation. `duo` is the real
// server with the real loop, in which the writer asks the colleague by itself. `asked` writes the events of one into a
// ledger by hand, for everything that only reads them.

import type { BlobRef, ProjectConfig } from "@keraia/schema";
import type { FauxScript, FauxTurn } from "@keraia/providers";
import { type Exchange, ask, step } from "../../../audit/test/agents/support.ts";
import { Desk, KERNEL, MODEL } from "../../../kernel/test/document/support/desk.ts";
import type { ScriptedModels } from "../support/models.ts";
import { scriptedModels } from "../support/models.ts";
import { type Request, type Scene, type SceneOptions, scene } from "../sessions/support.ts";

export { Desk };

/** The family of the colleague. That of the writer is `faux/a`. */
export const FAMILY = "faux/b";
const capabilities = { tools: true, structured_output: "json_schema", context_window: 200_000, max_output: 8_000 } as const;

export interface DuoOptions extends SceneOptions {
  /** What the colleague says, one turn per request; a function answers all of them. */
  colleague?: FauxScript | ((request: Request) => FauxTurn);
}

export interface Duo extends Scene {
  /** What the colleague was sent. */
  asked(): readonly Request[];
}

/** A server whose writer is `gen` and whose colleague is `other`, with its own script. */
export async function duo({ colleague = [], settings = (config) => config, wrap = (models) => models, ...options }: DuoOptions = {}): Promise<Duo> {
  const script: FauxScript = typeof colleague === "function" ? Array.from({ length: 60 }, () => colleague) : colleague;
  const theirs = scriptedModels({ other: { script, options: { model: "gen-2", family: FAMILY, capabilities } } });
  const both = (models: ScriptedModels): ScriptedModels => {
    const of = (name: string) => (name === "other" ? theirs : models);
    return { ...models, open: (name) => of(name).open(name), requests: (name) => of(name).requests(name), hold: (name) => of(name).hold(name) };
  };
  const run = await scene({ ...options, wrap: (models) => wrap(both(models)), settings: (config: ProjectConfig) => settings({ ...config, roles: { ...config.roles, colleague: "other" } }) });
  return { ...run, asked: () => run.models.requests("other") };
}

/** The writer asks, gets its answer and ends its turn. */
export function asked(desk: Desk, answer?: Parameters<typeof ask>[1]): Exchange {
  const exchange = ask(desk, answer);
  const call = step(desk, desk.session, MODEL as Parameters<typeof step>[2]);
  const [text, markup] = ["Done.", "[]"].map((words) => desk.blobs.put(words, { class: "chat" })) as [BlobRef, BlobRef];
  desk.record({ type: "assistant.visible", actor: KERNEL, session: desk.session, data: { call, text, markup, unbound: { numbers: 0, citations: 0, quotes: 0 } } });
  return exchange;
}

/** Closes the project of a desk and serves it with every module as it is shipped. */
export async function opened(desk: Desk, options: SceneOptions = {}): Promise<Scene> {
  desk.project.close();
  return scene({ root: desk.project.paths.root, isWhole: true, ...options });
}
