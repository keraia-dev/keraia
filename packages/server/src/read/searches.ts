// SPDX-License-Identifier: AGPL-3.0-only

import type { ClaimStatus } from "@keraia/kernel/document";
import type { Ulid } from "@keraia/schema";
import type { DisplayText, Search, SearchSummary } from "../contract/index.ts";
import { refuse } from "../codes.ts";
import { displayText } from "../text.ts";
import { type Ask, documentIn } from "./ask.ts";
import type { SearchFact } from "./facts.ts";
import { pageOf } from "./page.ts";
import type { answers } from "./routes.ts";
import { webAddress } from "./web.ts";
import { recordOf } from "./works.ts";

/** Whether a passage of the work was shown to the agent after this search had found it. */
const isOpened = ({ look }: Ask, { event }: SearchFact, source: string): boolean => look.readAt(source) > event.seq;

export function searchSummary(ask: Ask, trace: Ulid): SearchSummary | undefined {
  const search = ask.look.facts.searches.get(trace);
  const handle = ask.look.handleOf(trace);
  // Nobody can name a search without a handle, and one outside of a session has no reader.
  if (!search || !handle || search.event.session === undefined) return undefined;
  const { data, session, ts } = search.event;
  const limits = Object.entries(data.filters).map(([name, value]) => ({ name, value: displayText(value) }));
  return {
    trace, handle, session, at: ts, query: displayText(data.query), ...(limits.length > 0 && { limits }),
    registries: data.registries.map((registry) => {
      const answer = data.results.find((result) => result.registry === registry);
      if (answer) return { registry, outcome: "ok", count: answer.count };
      // Not zero: nobody knows what this registry would have said.
      const attempt = data.responses.findLast((response) => response.registry === registry)?.fetch;
      return { registry, outcome: "undetermined", ...(attempt?.outcome === "undetermined" && { reason: attempt.reason }) };
    }),
    web: data.registries.some((registry) => registry.startsWith("web:")),
    opened: new Set(search.candidates.flatMap(({ target }) => (isOpened(ask, search, target.id) ? [ask.look.canonical(target.id)] : []))).size,
  };
}

/** What a claim of absence rests on, in its order. */
export const searchesBehind = (ask: Ask, { version }: ClaimStatus): SearchSummary[] => (version.content.traces ?? []).flatMap((trace) => searchSummary(ask, trace) ?? []);

function resultsOf(ask: Ask, search: SearchFact): Search["results"] {
  return search.candidates.map(({ handle, target }) => {
    const source = ask.look.canonical(target.id);
    const known = ask.look.facts.sources.get(source);
    const address = target.kind === "web" ? webAddress(target.url) : undefined;
    const rest = { ...address, opened: isOpened(ask, search, target.id) };
    // Until the work is registered, the ledger has no record of it but the ID.
    if (!known) return { handle, title: displayText(address?.url ?? source), ...rest };
    const resultOf = (csl: string): Search["results"][number] => {
      const { title, authors, year } = recordOf(source, csl);
      return { handle, source, title, ...(authors.length > 0 && { authors: authors as readonly DisplayText[] }), ...(year !== undefined && { year }), ...rest };
    };
    return ask.draft.fill([known.data.csl], resultOf, () => resultOf(""));
  });
}

export const searchRoutes = (answer: ReturnType<typeof answers>) => ({
  listSearches: answer<"listSearches">((ask, { document, ...paging }) => {
    const { facts } = ask.look;
    const view = document === undefined ? undefined : documentIn(ask, document).view;
    const all = [...facts.searches.values()].filter(({ event }) => !view || view.covers(event)).flatMap(({ event }) => {
      const summary = searchSummary(ask, event.data.trace);
      return summary ? [{ seq: event.seq, summary }] : [];
    }).reverse();
    const { items, nextPage } = pageOf(all, ({ seq }) => [-seq], [0], paging);
    return { items: items.map(({ summary }) => summary), nextPage };
  }),
  getSearch: answer<"getSearch">((ask, { trace }) => {
    const summary = searchSummary(ask, trace);
    if (!summary) throw refuse("not_found");
    return { ...summary, results: resultsOf(ask, ask.look.facts.searches.get(trace)!) };
  }),
});
