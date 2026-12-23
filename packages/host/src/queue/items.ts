// SPDX-License-Identifier: AGPL-3.0-only

// The items of the queue in the ledger, and those that are missing. A version gets another item only for a more urgent
// reason than it has one for already. Whether an item is still open is never recorded: it follows from the claim.

import { KERNEL_ACTOR, type Projection, newUlid } from "@keraia/kernel/core";
import { type ClaimStatus, documentState, labelClaims } from "@keraia/kernel/document";
import type { ClaimRef, EventData, LedgerEvent, NewEvent, Slug, SourceId, Ulid } from "@keraia/schema";
import type { Clock, RandomBytes, State } from "../ports.ts";
import { activeView } from "../verify/index.ts";
import { PRIORITY, type QueueKind, failedSources, needsIn } from "./needs.ts";

type Item = EventData<"queue.item_created">;

export interface QueueState {
  readonly items: Map<Ulid, Item>;
  /** Priority of the most urgent item about each version, by `nameOf`. */
  readonly urgency: Map<string, number>;
  readonly sources: Map<Slug, Item[]>;
  readonly submitted: Map<Slug, LedgerEvent<"document.submitted">[]>;
}

const nameOf = ({ claim, version }: ClaimRef): string => `${claim} ${version}`;

export const queueState: Projection<QueueState> = {
  init: () => ({ items: new Map(), urgency: new Map(), sources: new Map(), submitted: new Map() }),
  on: {
    "queue.item_created": ({ items, urgency, sources }, { data }) => {
      items.set(data.item, data);
      if (data.claim) urgency.set(nameOf(data.claim), Math.min(data.priority, urgency.get(nameOf(data.claim)) ?? Infinity));
      else if (data.source !== undefined) sources.set(data.document, [...(sources.get(data.document) ?? []), data]);
    },
    "document.submitted": ({ submitted }, event) => { submitted.set(event.data.document, [...(submitted.get(event.data.document) ?? []), event]); },
  },
};

/**
 * Whether anybody but the agent has to care about a claim yet. While the agent writes, it may still change everything; what
 * it has handed in, what a person has written since, and what it may not touch any more is for the person.
 */
function isHandedIn(submitted: number): (status: ClaimStatus) => boolean {
  return ({ claim, version }) => claim.state === "parked" || version.seq < submitted || (submitted >= 0 && version.author.kind === "human");
}

/** Items that this document needs and does not have, the most urgent first and otherwise in the order of the claims. */
export function missingItems(state: State, document: Slug, { clock, random }: { clock: Pick<Clock, "now">; random: RandomBytes }): NewEvent<"queue.item_created">[] {
  if (!state.of(documentState).documents.has(document)) return [];
  const view = activeView(state, document);
  if (!view) return [];
  const queue = state.of(queueState);
  const submitted = queue.submitted.get(document)?.findLast((event) => view.has(event))?.seq ?? -1;
  const handedIn = [...labelClaims(view).values()].filter(isHandedIn(submitted));
  const needsOf = needsIn(view);

  const missing: { kind: QueueKind; about: Pick<Item, "claim"> | { source: SourceId; check: Ulid } }[] = handedIn.flatMap((status) => {
    const [kind] = needsOf(status);
    const claim: ClaimRef = { claim: status.version.claim, version: status.version.version };
    return kind !== undefined && PRIORITY[kind] < (queue.urgency.get(nameOf(claim)) ?? Infinity) ? [{ kind, about: { claim } }] : [];
  });
  // One for each work, however many claims cite it. The same result of a repeated check is no news.
  const seen = new Set((queue.sources.get(document) ?? []).flatMap(({ source, check }) => view.state.checks.get(source!)?.filter(({ data }) => data.check === check).map((event) => sayingOf(source!, event)) ?? []));
  for (const { source, result } of handedIn.filter(({ result: { label } }) => label !== "none").flatMap((status) => failedSources(view, status))) {
    const saying = sayingOf(source, result);
    if (seen.has(saying)) continue;
    seen.add(saying);
    missing.push({ kind: "source_check", about: { source, check: result.data.check } });
  }
  return missing.toSorted((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind]).map(({ kind, about }) => (
    { type: "queue.item_created", actor: KERNEL_ACTOR, data: { item: newUlid({ now: () => clock.now(), random }), document, priority: PRIORITY[kind], kind, ...about } }
  ));
}

const sayingOf = (source: SourceId, { data }: LedgerEvent<"check.recorded">): string => `${source} ${data.code} ${"reason" in data ? data.reason : ""}`;
