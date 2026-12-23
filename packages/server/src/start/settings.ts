// SPDX-License-Identifier: AGPL-3.0-only

import { hashJson } from "@keraia/kernel/core";
import { parseConfig } from "@keraia/kernel/project";
import { destinationOf, passesOn } from "@keraia/providers";
import type { ProjectConfig, Sha256 } from "@keraia/schema";

/** A setting that sends something out of the folder, uses a key, reads another folder or starts a program. */
export interface Reaching {
  readonly name: string;
  readonly value: unknown;
  /** What the person allowed before, if that was something else. */
  readonly was?: unknown;
}
/** All settings of that kind with their values, also when these are harmless. */
export type Reach = Readonly<Record<string, unknown>>;

type Model = ProjectConfig["models"][string];

/** The variable whose value goes to the provider, also where the settings leave the choice to packages/providers. */
function keyOf(model: Model): string | undefined {
  const { variable } = destinationOf(model);
  if (variable !== undefined) return variable;
  const { provider } = model;
  switch (provider) {
    // An address without a key, a client with a login of its own, and the scripted one.
    case "anthropic": case "openai-chat": case "openai-responses": case "gemini": case "claude-cli": case "codex-cli": case "faux": return undefined;
    // A new kind has to be put here before anything compiles. Until then the person is asked.
    default: return provider satisfies never;
  }
}

/**
 * What a person is shown of a setting, and whether that needs no question in a new project: it reaches nowhere, or it is
 * no looser than our own default. `isCoveredBy`: whether what was allowed before allows this as well. Without it only
 * the same value does. `null`: the setting never reaches anywhere by itself.
 */
type Judged = [value: unknown, isHarmless: boolean, isCoveredBy?: (was: unknown) => boolean];
/** One line for every key: a new one in packages/schema does not compile before somebody has decided here. */
type Table<T> = { readonly [Key in keyof T]-?: ((all: T) => Judged) | null };

const ifGiven = (value: unknown): Judged => [value, value === undefined];
/** A switch that is dangerous in one position. */
const switched = (value: boolean, loose: boolean, usual: boolean): Judged => [value, value !== loose || usual === loose, (was) => value !== loose || was === loose];
const has = (was: unknown, value: string): boolean => Array.isArray(was) && was.includes(value);
const isOwn = (folder: string): boolean => folder === "library/" || folder === "library";

const USUAL = parseConfig({ project: { name: "usual" } });

/** What is really used: a service stands for an address and a variable, and an update of Keraia can change both. */
const MODEL: Table<Model> = {
  provider: ({ provider }) => [provider, false],
  service: ({ service }) => ifGiven(service),
  base_url: (model) => ifGiven(destinationOf(model).address),
  api_key_env: (model) => ifGiven(keyOf(model)),
  model: (model) => ifGiven(passesOn(model) ? model.model : undefined),
  // Nobody can see from such a name where it leads.
  alias: ({ alias }) => ifGiven(alias),
  // How a model is asked and what is made of its answer.
  family: null, capabilities: null, price: null, timeouts: null,
};
const WEB: Table<ProjectConfig["web"]> = {
  search: ({ search }) => [search, search === "none"],
  searxng_url: ({ searxng_url }) => [searxng_url, searxng_url === ""],
  brave_api_key_env: ({ brave_api_key_env }) => [brave_api_key_env, brave_api_key_env === "BRAVE_API_KEY"],
  confirm_queries: ({ confirm_queries }) => switched(confirm_queries, false, USUAL.web.confirm_queries),
};
const SOURCES: Table<ProjectConfig["sources"]> = {
  openalex_api_key_env: ({ openalex_api_key_env }) => [openalex_api_key_env, openalex_api_key_env === "OPENALEX_API_KEY"],
  s2_api_key_env: ({ s2_api_key_env }) => [s2_api_key_env, s2_api_key_env === "S2_API_KEY"],
  library: ({ library }) => [library, library.every(isOwn), (was) => library.every((folder) => isOwn(folder) || has(was, folder))],
  registries: ({ registries }) => [registries, registries.every((name) => USUAL.sources.registries.includes(name)), (was) => registries.every((name) => has(was, name))],
  zotero: null, // below
  contact_email: null,
};
const TOOLS: Table<ProjectConfig["tools"]> = {
  shell: ({ shell }) => switched(shell, true, USUAL.tools.shell), workspace: ({ workspace }) => switched(workspace, true, USUAL.tools.workspace),
  web_read: ({ web_read }) => switched(web_read, true, USUAL.tools.web_read), web_search: ({ web_search }) => switched(web_search, true, USUAL.tools.web_search),
};
const ZOTERO: Table<ProjectConfig["sources"]["zotero"]> = { enabled: ({ enabled }) => [enabled, !enabled], collection: null };

type Entry = [name: string, ...judged: Judged];
const judge = <T extends object>(path: string, table: Table<NoInfer<T>>, all: T): Entry[] =>
  (Object.entries(table) as [string, Table<T>[keyof T]][]).flatMap(([key, of]): Entry[] => (of ? [[`${path}.${key}`, ...of(all)]] : []));

/** With the values that need no question. */
function entries({ models, web, sources, tools, roles: _roles, project: _project, human: _human, ...undecided }: ProjectConfig): Entry[] {
  // `roles` chooses among the models, each of which is asked for.
  // A new part of keraia.toml does not compile before it stands above, too.
  undecided satisfies Record<string, never>;
  return [
    ...Object.entries(models).flatMap(([name, model]) => judge(`models.${name}`, MODEL, model)),
    ...judge("web", WEB, web), ...judge("sources", SOURCES, sources), ...judge("sources.zotero", ZOTERO, sources.zotero), ...judge("tools", TOOLS, tools),
  ];
}

const isEqual = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Going back to our default is a question as well, if the person had chosen something stricter. */
const isLooser = ([name, value, isHarmless, isCoveredBy]: Entry, allowed: Reach): boolean =>
  (isCoveredBy && allowed[name] !== undefined ? !isCoveredBy(allowed[name]) : !isHarmless && !isEqual(value, allowed[name]));

/** What a person has to allow, and nothing if what was allowed before covers all of it. */
export function toBeAllowed(config: ProjectConfig, allowed: Reach = {}): Reaching[] {
  const all = entries(config);
  if (!all.some((entry) => isLooser(entry, allowed))) return [];
  return all.filter((entry) => !entry[2] || isLooser(entry, allowed)).map(([name, value]) => ({ name, value, ...(allowed[name] !== undefined && !isEqual(value, allowed[name]) && { was: allowed[name] }) }));
}

export const reachOf = (config: ProjectConfig): Reach => Object.fromEntries(entries(config).filter(([, value]) => value !== undefined).map(([name, value]) => [name, value]));

/** Stands for exactly these names with these values. The launcher offers it, and the server compares it with what it has read itself. */
export const hashOfSettings = (settings: readonly Reaching[]): Sha256 => hashJson(settings.map(({ name, value }) => ({ name, value })));
