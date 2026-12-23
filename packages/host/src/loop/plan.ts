// SPDX-License-Identifier: AGPL-3.0-only

import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { EventData, NewEvent } from "@keraia/schema";
import type { Transaction } from "../ports.ts";
import { type SessionRecord, plansOf, sessionsState } from "./state.ts";

export type PlanData = EventData<"plan.recorded">;

/** The next number in this history. */
export const nextVersion = (tx: Pick<Transaction, "of">, record: SessionRecord): number => Math.max(0, ...plansOf(tx.of(sessionsState), record.id).map(({ data }) => data.version)) + 1;

/**
 * What a confirmation brings about besides itself: the document, if this is its first plan, and the message with which the
 * work goes on. A plan has no title of its own, so a document of one section is called like it and any other by its question.
 */
export function afterConfirmation(tx: Transaction, record: SessionRecord, plan: Pick<PlanData, "plan" | "question" | "outline">, isEdited: boolean): NewEvent[] {
  const sessions = tx.of(sessionsState);
  const { document, id: session } = record;
  const title = plan.outline.length === 1 ? plan.outline[0]!.title : plan.question;
  const language = sessions.configs.get(record.started!.config)?.project.language ?? "en";
  const message = `The plan is confirmed${isEdited ? ", with changes by the person" : ""}. It stands in <project>. Work by it.`;
  return [
    ...(sessions.documents.has(document) ? [] : [{ type: "document.created", actor: KERNEL_ACTOR, session, data: { document, title, language, plan: plan.plan } } satisfies NewEvent]),
    { type: "input.received", actor: KERNEL_ACTOR, session, data: { text: tx.kernel.blobs.put(message, { class: "chat" }), mode: "queue", origin: "plan_confirmed" } },
  ];
}
