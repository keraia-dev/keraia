// SPDX-License-Identifier: AGPL-3.0-only

// What needs the person. Nobody asks for an item: whenever something has happened that can give a claim a new reason, the
// items that its document lacks are recorded. They follow from the ledger, so a crash loses none: `wake` after a start
// finds what was not written any more.

import { documentState } from "@keraia/kernel/document";
import type { LedgerEvent, Slug } from "@keraia/schema";
import type { HostPorts, State } from "../ports.ts";
import { verifyState } from "../verify/index.ts";
import { type FollowUpPorts, createFollowUp } from "./follow-up.ts";
import { missingItems } from "./items.ts";

export { type FollowUpPorts, createFollowUp } from "./follow-up.ts";
export { type QueueState, missingItems, queueState } from "./items.ts";
export { PRIORITY, type QueueKind, failedSources, isSettled, needsIn } from "./needs.ts";

export type QueuePorts = FollowUpPorts & Pick<HostPorts, "journal" | "random">;

export interface Queue {
  /** Looks through these documents, or through all, for what was left when the last process ended. */
  wake(documents?: readonly Slug[]): void;
}

/**
 * After what there may be a new reason. What the agent writes counts when it is handed in. Checks of a claim that are
 * repeated come in many commands, so whoever repeats them says when all are there (`wake`).
 */
function isOccasion({ type, actor, data }: LedgerEvent): boolean {
  switch (type) {
    case "document.submitted": case "audit.completed": case "claim.parked": case "human.decided": case "document.branch_selected": case "session.started": return true;
    case "claim.revised": return actor.kind === "human";
    case "check.recorded": return "source" in data.target && data.verdict !== "pass";
    default: return false;
  }
}

/** `batch`: events in one command, at most. */
export function createQueue(ports: QueuePorts, { batch }: { batch: number }): Queue {
  const { journal } = ports;
  const wake = createFollowUp(ports, "queue", async (document) => {
    // A command without an event would still take its turn at the ledger, so it is not even begun.
    if (journal.read((state) => missingItems(state, document, ports).length) === 0) return false;
    const { value: isMore } = await journal.record((tx) => {
      const missing = missingItems(tx, document, ports);
      tx.append(...missing.slice(0, batch));
      return missing.length > batch;
    });
    return isMore;
  });
  journal.follow((events) => {
    const occasions = events.filter(isOccasion);
    if (occasions.length > 0) wake(journal.read((state) => documentsOf(state, occasions)));
  });
  return { wake: (documents = journal.read((state) => [...state.of(documentState).documents.keys()])) => wake(documents) };
}

/** A fact about a work concerns every document that cites it, and so does whatever names no document. */
function documentsOf(state: State, events: readonly LedgerEvent[]): Slug[] {
  const all = [...state.of(documentState).documents.keys()];
  const { docs } = state.of(verifyState);
  const ofAll = events.some(({ doc, type, data }) => doc === null || doc === undefined || (type === "check.recorded" && "source" in data.target));
  return ofAll ? all : all.filter((document) => events.some(({ doc }) => doc === docs.get(document)));
}
