// SPDX-License-Identifier: AGPL-3.0-only

// SRC. What a person does with sources: importLibrary and addWebUrls. The tools of the generator are in
// packages/host/src/tools/sources; they and the import share one way to the registries.

import { EXTRACTOR_PROMPT, Registries, type SourceSettings, createSourceTools, registryKeys, secretOf } from "@keraia/host/sources";
import type { ProjectConfig } from "@keraia/schema";
import type { Core, CreateModule, Module } from "../ports/index.ts";
import { importLibrary } from "./import.ts";
import { type Scan, scanInThread } from "./scan.ts";
import { addWebUrls } from "./web-urls.ts";

/** `replaced` is for tests. */
export function createSourcesWith(core: Core, { scan = scanInThread, pageTimeoutMs }: { scan?: Scan; pageTimeoutMs?: number } = {}): Module {
  const settings = { ...settingsOf(core), ...(pageTimeoutMs !== undefined && { pageTimeoutMs }) };
  const registries = new Registries(core, settings.keys);
  return {
    routes: { importLibrary: { command: importLibrary(core, registries, scan) }, addWebUrls: { command: addWebUrls(core) } },
    tools: createSourceTools(core, settings, registries),
    prompts: { extractor: EXTRACTOR_PROMPT },
  };
}

export const createSources: CreateModule = (core) => createSourcesWith(core);

/** Keys come from the variables that the settings name and stay in the registry client. */
function settingsOf({ site: { config, policy }, limits }: Pick<Core, "site" | "limits">): SourceSettings {
  const { sources, web, tools }: ProjectConfig = config;
  return {
    registries: sources.registries, tools,
    keys: registryKeys(config),
    web: { search: web.search, braveKey: secretOf(web.brave_api_key_env), ...(web.searxng_url !== "" && { searxngUrl: web.searxng_url }) },
    redistributable: policy.release.full_snapshot_licenses, fragmentsPerSnapshot: limits.fragmentsPerSnapshot,
  };
}
