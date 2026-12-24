// SPDX-License-Identifier: AGPL-3.0-only

// What needs the human. Items are recorded when something comes up; whether one is still open is never recorded, because it
// follows from the claim, its decision and its checks as they are now. So an item whose answer stops to hold is open again.

import { isSettled } from "@keraia/host";
import type { ClaimStatus } from "@keraia/kernel/document";
import type { LedgerEvent, Slug } from "@keraia/schema";
import type { QueueItem } from "../contract/index.ts";
import type { Ask } from "./ask.ts";
import { citesOf, claimSummary, vectorOf } from "./claims.ts";
import type { DocumentLook } from "./look.ts";
import { type Place, pageOf } from "./page.ts";
import type { answers } from "./routes.ts";
import { searchesBehind } from "./searches.ts";
import { Works } from "./works.ts";

type Created = LedgerEvent<"queue.item_created">;
interface Open { readonly event: Created; readonly doc: DocumentLook; readonly status?: ClaimStatus }

function openIn(ask: Ask, doc: DocumentLook, event: Created): Open | undefined {
  const { claim: about, source, check, kind } = event.data;
  if (about) {
    const status = doc.statuses.get(about.claim);
    // Another version is another claim: whatever was asked about this one has no answer any more (REVIEW-05).
    if (!status || status.version.version !== about.version || status.result.label === "none") return undefined;
    if (isSettled(doc.view, status)) return undefined;
    // An override answers an item about a source without deciding on the claim.
    if (kind === "source_check") return doc.rules.sources(status.version).every(({ result, lifted }) => lifted || result?.data.verdict === "pass") ? undefined : { event, doc, status };
    // Drawn for a person to read, whatever the claim is like. Every other item goes when its claim gives no reason any more.
    return kind === "sample" || doc.needsOf(status).length > 0 ? { event, doc, status } : undefined;
  }
  if (source === undefined) return { event, doc };
  const works = new Works(ask);
  const code = works.checks(source).find(({ data }) => data.check === check)?.data.code;
  const cited = ask.look.canonical(source);
  const waiting = [...doc.statuses.values()].filter((status) => status.result.label !== "none" && citesOf(doc, status.version).has(cited) && !isSettled(doc.view, status)
    && doc.rules.sources(status.version).some((need) => need.source === cited && (code === undefined || need.code === code) && !need.lifted && need.result?.data.verdict !== "pass"));
  return waiting.length > 0 ? { event, doc } : undefined;
}

/** The open items of a document, on its active branch. */
export function openItems(ask: Ask, doc: DocumentLook): Open[] {
  return ask.look.facts.queue.filter((event) => event.data.document === doc.slug && doc.view.has(event)).flatMap((event) => openIn(ask, doc, event) ?? []);
}

export function openCounts(ask: Ask): { open: number; urgent: number } {
  const items = [...ask.look.documents()].flatMap((doc) => openItems(ask, doc));
  return { open: items.length, urgent: items.filter(({ event }) => event.data.priority <= 2).length };
}

function itemView(ask: Ask, { event, doc, status }: Open): QueueItem {
  const { item, document, kind, priority, source } = event.data;
  const { sampled } = ask.look.facts;
  return {
    item, document, kind, priority,
    sampled: kind === "sample" || (status !== undefined && sampled.has(`${status.claim.id} ${status.version.version}`)),
    claim: status ? claimSummary(ask, doc, status) : null, vector: status ? vectorOf(ask, doc, status) : null,
    ...(status?.version.content.kind === "absence" && { traces: searchesBehind(ask, status) }),
    ...(source !== undefined && { source: new Works(ask).line(ask.look.canonical(source)) }),
    allowedActions: status ? doc.rules.actions(status) : [], createdAt: event.ts,
  };
}

/** Position in the list: urgency, then age. The number of the event stands for the age, because clocks jump. */
const placeOf = ({ event }: Open): Place => [event.data.priority, event.seq];

export const queueRoutes = (answer: ReturnType<typeof answers>) => ({
  listQueue: answer<"listQueue">((ask, { document, kind, ...paging }) => {
    const open = [...ask.look.documents(document as Slug | undefined)].flatMap((doc) => openItems(ask, doc));
    const kinds = Map.groupBy(open, ({ event }) => event.data.kind);
    const listed = (kind === undefined ? open : (kinds.get(kind) ?? [])).toSorted((a, b) => a.event.data.priority - b.event.data.priority || a.event.seq - b.event.seq);
    const { items, nextPage } = pageOf(listed, placeOf, [0, 0], paging);
    return { items: items.map((item) => itemView(ask, item)), nextPage, total: listed.length, counts: [...kinds].map(([kind, { length }]) => ({ kind, count: length })).sort((a, b) => (a.kind < b.kind ? -1 : 1)) };
  }),
});
