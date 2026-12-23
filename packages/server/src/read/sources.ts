// SPDX-License-Identifier: AGPL-3.0-only

import type { SourceId, Ulid } from "@keraia/schema";
import type { Flag, FragmentText, Source } from "../contract/index.ts";
import { refuse } from "../codes.ts";
import { displayText } from "../text.ts";
import { type Ask, documentIn } from "./ask.ts";
import { citesOf } from "./claims.ts";
import { tableKey } from "./facts.ts";
import { pageOf } from "./page.ts";
import type { answers } from "./routes.ts";
import { pageOfSource, webAddress } from "./web.ts";
import { Works, checkView, isWeb } from "./works.ts";

/** How many active claims of the documents cite each work. */
function citations({ look }: Ask): Map<SourceId, number> {
  const counts = new Map<SourceId, number>();
  for (const doc of look.documents()) {
    for (const { version, result, claim } of doc.statuses.values()) {
      if (result.label === "none" || claim.state !== "active") continue;
      for (const source of citesOf(doc, version)) counts.set(source, (counts.get(source) ?? 0) + 1);
    }
  }
  return counts;
}

function sourceView(ask: Ask, id: SourceId): Omit<Source, "cursor"> {
  const { look } = ask;
  const known = look.facts.sources.get(id);
  if (!known) throw refuse("not_found");
  const works = new Works(ask);
  const into = look.canonical(id);
  const copies = works.snapshots(id);
  const best = works.best(id);
  // A page is where it was found; for a work its ID says where to look. What a record calls its address may lie.
  const address = isWeb(id) ? (webAddress(best?.data.finalUrl) ?? webAddress(best?.data.url) ?? pageOfSource(id)) : pageOfSource(id);
  return works.summary(id, citations(ask).get(into) ?? 0, {
    aliases: [...new Set([...known.data.aliases, ...works.aliases(id)])].filter((alias) => alias !== id), ...(into !== id && { mergedInto: into }), ...address,
    snapshots: copies.map(({ stored: { data }, extracted, fragments }) => ({
      snapshot: data.content.sha256, readAs: data.readAs, origin: data.origin, access: data.access, contentType: displayText(data.contentType), bytes: data.bytes, fetchedAt: data.fetchedAt,
      fragments: fragments?.data.fragments.length ?? 0, ...(fragments?.data.fragments[0] && { firstFragment: fragments.data.fragments[0].id }),
      ...(data.degraded && { degraded: data.degraded }),
      ...(extracted?.data.outcome === "failed" && { failure: extracted.data.reason }),
      ...(extracted?.data.outcome === "ok" && extracted.data.hidden && { hidden: { elements: extracted.data.hidden.elements, chars: extracted.data.hidden.chars } }),
    })),
    checks: works.checks(id).map((event) => checkView(event)),
  });
}

function fragmentView(ask: Ask, id: Ulid, context: number) {
  const found = ask.look.kernel.fragments.get(id);
  if (!found?.refs) throw refuse("not_found");
  const { record, snapshot, facts, text, refs } = found;
  const table = ask.look.facts.tables.get(tableKey(snapshot, text))?.data.fragments ?? [record];
  const at = Math.max(table.findIndex((fragment) => fragment.id === id), 0);
  const [before, after] = [table.slice(Math.max(0, at - context), at), table.slice(at + 1, at + 1 + context)];
  const more = {
    source: ask.look.canonical(facts.source), snapshot, readAs: facts.readAs, ...(record.page !== undefined && { page: record.page }),
    ...(record.section && record.section.label !== "" && { section: displayText(record.section.label) }),
  };
  return ask.draft.fill([refs.text], (whole) => {
    const points = [...whole];
    const cut = ({ start, end }: { start: number; end: number }) => points.slice(start, end).join("");
    const flags = new Set<Flag>(record.flags);
    if (facts.hidden) flags.add("hidden_text");
    const near = (fragments: typeof table): FragmentText[] => fragments.map((fragment) => ({ fragment: fragment.id, text: cut(fragment) }));
    return { fragment: id, ...more, text: cut(record), flags: [...flags].sort(), before: near(before), after: near(after) };
  });
}

export const sourceRoutes = (answer: ReturnType<typeof answers>) => ({
  listSources: answer<"listSources">((ask, { document, attention, ...paging }) => {
    const { look } = ask;
    const works = new Works(ask);
    const doc = document === undefined ? undefined : documentIn(ask, document);
    const cited = doc && new Set([...doc.statuses.values()].flatMap((status) => (status.result.label === "none" ? [] : [...citesOf(doc, status.version)])));
    // `attention`: something about it is not settled. A page of the web has nobody who could retract it.
    const settled = (id: SourceId) => works.identity(id).state === "pass" && (isWeb(id) || works.integrity(id).state === "clean");
    const all = [...look.facts.sources.keys()].map((id, i) => ({ id, i })).filter(({ id }) => look.canonical(id) === id && (!cited || cited.has(id)) && (attention !== true || !settled(id)));
    const { items, nextPage } = pageOf(all, ({ i }) => [i], [0], paging);
    const counts = citations(ask);
    return { items: items.map(({ id }) => works.summary(id, counts.get(id) ?? 0)), nextPage, total: all.length };
  }),
  getSource: answer<"getSource">((ask, { source }) => sourceView(ask, source)),
  getFragment: answer<"getFragment">((ask, { fragment, context }) => fragmentView(ask, fragment, context), { refuses: true }),
});
