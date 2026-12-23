// SPDX-License-Identifier: AGPL-3.0-only

// SRC. The tools of the generator for sources: `search`, `read`, `find`, `web_read` and `web_search`. All they show of a
// source is data, see present.ts. The commands and jobs of a person are in packages/server/src/sources.

import type { SourceId } from "@keraia/schema";
import type { Tool } from "../../ports.ts";
import { type Desk, type Hint, Remembered, type SourcePorts, type SourceSettings } from "./desk.ts";
import { findTool } from "./find.ts";
import { PassageIndex } from "./passages.ts";
import { readTool } from "./read.ts";
import { Registries } from "./registries.ts";
import { searchTool } from "./search.ts";
import { webReadTool, webSearchTool } from "./web.ts";

export { EXTRACTOR_PROMPT } from "./cards.ts";
export type { SourcePorts, SourceSettings } from "./desk.ts";
export type { SourceExtractor } from "./extractor.ts";
export type { RegistryKeys } from "./registries.ts";
export { Registries, registryKeys, secretOf } from "./registries.ts";
export { visible } from "./present.ts";
export { HANDED_OVER, documentOf, handOver } from "./people.ts";
export { handlesOf, sourceOf, sourcesState } from "./state.ts";
export { type Finding, fileId, identifyFile, isTurnedAway, knownFile, openFile, recordOrigin, takeFile, withGuess } from "./library.ts";
export type { TextPorts } from "./texts.ts";
export { type UrlRefusal, checkUrl, recheckUrl, targetOf } from "./urls.ts";

/** One set for a server: the sessions share the way to the registries, the index and what is remembered. */
export function createSourceTools(ports: SourcePorts, settings: SourceSettings, registries = new Registries(ports, settings.keys)): Tool[] {
  const desk: Desk = {
    ports, settings, registries, index: new PassageIndex(ports), hints: new Remembered<SourceId, Hint>(2_000), selections: new Remembered(200), pages: new Remembered(100),
  };
  return [
    searchTool(desk), readTool(desk), findTool(desk), ...(settings.tools.web_read ? [webReadTool(desk)] : []),
    ...(settings.tools.web_search && settings.web.search !== "none" ? [webSearchTool(desk)] : []),
  ];
}
