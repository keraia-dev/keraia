// SPDX-License-Identifier: AGPL-3.0-only

// How the agent hears that a person wants another version (spec 9.4, RUN-25): one message for all claims of a request,
// with their handles and nothing else. A comment could carry what the auditor said, so none is in it. Without a live
// session there is no message: the decisions stand, and the next session of the document begins with a list of them.

import { type SessionRecord, activeHead, sessionsState } from "@keraia/host";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import { documentState } from "@keraia/kernel/document";
import type { LedgerEvent } from "@keraia/schema";
import type { DecisionResult } from "../contract/index.ts";
import type { State, Transaction } from "../ports/index.ts";
import type { Found } from "./look.ts";

type Delivery = NonNullable<DecisionResult["delivery"]>;

/** Such a pause ends with an answer to what was asked, and a request about claims is none. */
const isAsking = ({ pause }: SessionRecord): boolean => pause !== undefined && ["escalation", "query_confirmation", "plan_confirmation"].includes(pause.reason);

export function requestRevisions(tx: Transaction, claims: readonly Found[]): void {
  for (const [{ head }, found] of Map.groupBy(claims, ({ doc }) => doc)) {
    if (head.ended) continue;
    const text = found.map(({ status: { claim } }) => `revise ${claim.handle} (requested by human)`).join("\n");
    tx.append({ type: "input.received", actor: KERNEL_ACTOR, session: head.id, data: { text: tx.kernel.blobs.put(text, { class: "chat" }), mode: "queue", origin: "revision_request" } });
    if (head.pause && !isAsking(head)) tx.append({ type: "session.resumed", actor: KERNEL_ACTOR, session: head.id, data: { cause: "input" } });
  }
}

/** When the agent gets the message. If the claims are of several documents, the last of them counts. */
export function deliveryOf(state: State, events: readonly LedgerEvent[]): Delivery | undefined {
  const { claimDocuments } = state.of(documentState);
  const documents = new Set(events.flatMap(({ type, data }) => (type === "human.decided" && data.decision === "request_revision" ? [claimDocuments.get(data.claim)] : [])));
  if (documents.size === 0) return undefined;
  const sessions = state.of(sessionsState);
  const told = new Set(events.flatMap(({ type, session }) => (type === "input.received" ? [session] : [])));
  if (told.size < documents.size) return "next_session";
  return [...documents].some((document) => document !== undefined && isAsking(activeHead(sessions, document)!)) ? "after_question" : "now";
}
