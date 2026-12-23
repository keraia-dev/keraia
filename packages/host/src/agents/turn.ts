// SPDX-License-Identifier: AGPL-3.0-only

// What is different when the loop drives a conversation: who is asked, how far it may go, and when it ends. Everything
// else is the loop of the writer.

import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { NewEvent } from "@keraia/schema";
import { planText } from "../loop/digest.ts";
import { type PlanRecord, type SessionRecord, type SessionsState, type Step, askerIn, questionIn, setsBack } from "../loop/state.ts";
import type { Input } from "../loop/state.ts";
import type { Transaction } from "../ports.ts";
import { STEPS } from "./limits.ts";

/** Steps without a break: those of a conversation for one question, or those of the writer until a person has to look. */
export const stepLimit = ({ asker }: Pick<SessionRecord, "asker">, steps: number): number => (asker ? STEPS : steps);

/** Whether no tool was allowed in this step. The writer needs one step after the last of its colleague. */
export const wasLast = (record: Pick<SessionRecord, "asker">, { nth, shared = 0 }: Pick<Step, "nth" | "shared">, steps: number): boolean =>
  nth >= stepLimit(record, steps) || shared >= steps - 1;

/** Steps that this session may still make now, before the next request is made. */
export function stepsLeft(sessions: SessionsState, record: SessionRecord, inputs: readonly Input[], steps: number, received: number): number {
  const own = inputs.some(setsBack) ? stepLimit(record, steps) : stepLimit(record, steps) - record.used;
  const asker = record.asker && askerIn(sessions, questionIn(record, received));
  return asker ? Math.min(own, steps - 1 - asker.used) : own;
}

/** The plan as the system prompt has it. A colleague cannot propose one. */
export const planFor = ({ asker }: SessionRecord, plan: PlanRecord | undefined): string => (asker && !plan ? "# Plan\nNo plan is confirmed yet." : planText(plan?.data));

/**
 * A conversation begins anew after a refusal only. It gets no digest of the document: what a colleague knows of it is what
 * it was shown, and the draft and the other claims were not.
 */
export const freshStart = (tx: Transaction, { id, epoch }: SessionRecord): NewEvent => ({
  type: "context.epoch_started", actor: KERNEL_ACTOR, session: id,
  data: { epoch: epoch.number + 1, reason: "refusal", digest: tx.kernel.blobs.put("This conversation begins anew. A provider refused to answer what was said in it before, and it is not repeated here.", { class: "model_traffic", sources: [] }) },
});
