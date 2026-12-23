// SPDX-License-Identifier: AGPL-3.0-only

// What the tools about sources share: ports, settings, one way to the registries and a few things worth remembering.

import type { CslItem } from "@keraia/kernel/registry";
import { type DocumentView, documentState } from "@keraia/kernel/document";
import type { ExtractionResult, Handle, HandleTarget, ProjectConfig, RegistryName, Sha256, SourceId, Ulid } from "@keraia/schema";
import { type HostPorts, type State, ToolDenied } from "../../ports.ts";
import type { Selection } from "./cards.ts";
import { sessionsState } from "../../loop/state.ts";
import type { SourceExtractor } from "./extractor.ts";
import type { PassageIndex } from "./passages.ts";
import type { ReadingSettings } from "./reading.ts";
import { type Registries, type RegistryKeys } from "./registries.ts";
import { viewOf } from "./state.ts";

export type SourcePorts = Pick<HostPorts, "clock" | "steps" | "journal" | "blobs" | "live" | "life" | "calls" | "models" | "net"> & { readonly extractor: SourceExtractor };

export interface SourceSettings extends ReadingSettings {
  /** The registries of the project, in the order of the settings. */
  readonly registries: readonly RegistryName[];
  readonly keys: RegistryKeys;
  readonly tools: Pick<ProjectConfig["tools"], "web_read" | "web_search">;
  readonly web: { readonly search: ProjectConfig["web"]["search"]; readonly searxngUrl?: string; readonly braveKey?: string | undefined };
  /** For one page, in milliseconds. */
  readonly pageTimeoutMs?: number;
}

/** What a search showed of a candidate that has no DOI. After a restart the recorded answers have to do. */
export interface Hint { readonly csl: CslItem; readonly openAccessPdf?: string }

/** A map that forgets what was used longest ago. */
export class Remembered<K, V> {
  readonly #entries = new Map<K, V>();
  readonly #most: number;
  constructor(most: number) { this.#most = most; }
  get(key: K): V | undefined {
    const value = this.#entries.get(key);
    if (value !== undefined) this.set(key, value);
    return value;
  }
  set(key: K, value: V): void {
    this.#entries.delete(key);
    this.#entries.set(key, value);
    if (this.#entries.size > this.#most) this.#entries.delete(this.#entries.keys().next().value!);
  }
}

export interface Desk {
  readonly ports: SourcePorts;
  readonly settings: SourceSettings;
  readonly registries: Registries;
  readonly index: PassageIndex;
  readonly hints: Remembered<SourceId, Hint>;
  readonly selections: Remembered<string, Selection>;
  /** What pages say about themselves and where they link to: the ledger keeps their text alone. */
  readonly pages: Remembered<Sha256, NonNullable<ExtractionResult["page"]>>;
}

/** What an `s:` handle stands for. The model gets to know why another one will not do. */
export function sourceTarget(state: State, session: Ulid, handle: Handle): Extract<HandleTarget, { kind: "work" | "web" }> {
  const found = viewOf(state, session).resolve(handle, Infinity);
  if (!found?.read) throw new ToolDenied("unknown_handle", `There is no handle ${handle} in this session. Take one that a search, a page or the user gave you.`);
  if (found.target.kind !== "work" && found.target.kind !== "web") throw new ToolDenied("wrong_handle_kind", `${handle} is not a source. Sources have handles that begin with s:.`);
  return found.target;
}

/** Name of the model that chooses passages for this session, or `none`. Whoever chose it has chosen who gets the text, so later settings do not count (SRC-11). */
export function extractorOf(state: State, session: Ulid): string {
  const { sessions, configs } = state.of(sessionsState);
  return configs.get(sessions.get(session)!.started!.config)!.roles.extractor;
}

/** The question of the plan in force, for the extractor. Without a confirmed plan nobody has said what matters. */
export function questionOf(state: State, view: DocumentView): string | undefined {
  const { confirmations, plans } = state.of(documentState);
  return confirmations.filter((event) => view.has(event)).map(({ data }) => plans.get(data.plan)).findLast((plan) => plan?.document === view.document)?.question;
}
