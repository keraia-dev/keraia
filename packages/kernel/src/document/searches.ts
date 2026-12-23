// SPDX-License-Identifier: AGPL-3.0-only

// What a claim of absence rests on. The sentence of the kernel and the item in the queue of a person are both made from
// this, so that nobody signs something else than what the document says.

import type { EventData, RegistryName, Timestamp, Ulid } from "@keraia/schema";
import type { DocumentView } from "./view.ts";

type Performed = EventData<"search.performed">;
export interface Search extends Pick<Performed, "trace" | "query" | "filters"> {
  at: Timestamp;
  /** `count` is what the registry says it found, `ids` are the records it returned. */
  answers: Performed["results"];
  /** Registries that were asked and gave no answer. */
  silent: RegistryName[];
}

/** The searches in the order in which the claim names them, nothing merged. */
export const searchesOf = (view: DocumentView, traces: readonly Ulid[]): Search[] =>
  traces.flatMap((id) => {
    const event = view.state.traces.get(id);
    if (!event) return [];
    const { trace, query, filters, registries, results } = event.data;
    return [{ trace, at: event.ts, query, filters, answers: results, silent: registries.filter((name) => !results.some(({ registry }) => registry === name)) }];
  });
