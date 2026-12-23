// SPDX-License-Identifier: AGPL-3.0-only

// How open work ends when nobody will finish it: after a stop, at a pause, and at the start after a crash. Whatever a
// call may have done stays as it is, and it is never made again by itself.

import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { NewEvent, Ulid } from "@keraia/schema";
import type { Recovery, ToolDenied, ToolFailed } from "../ports.ts";
import { type PauseReason, type SessionRecord, type SessionsState, deliverable, isByAPerson, openCalls, sessionsState, standingOf } from "./state.ts";

export const denied = (session: Ulid, invocation: Ulid, reason: ToolDenied["reason"]): NewEvent => ({ type: "tool.denied", actor: KERNEL_ACTOR, session, data: { invocation, reason } });
export const failed = (session: Ulid, invocation: Ulid, reason: ToolFailed["reason"]): NewEvent => ({ type: "tool.failed", actor: KERNEL_ACTOR, session, data: { invocation, reason } });
export const paused = (session: Ulid, reason: PauseReason): NewEvent => ({ type: "session.paused", actor: KERNEL_ACTOR, session, data: { reason } });

/** Calls that will never run. */
export const denyRest = (record: SessionRecord, reason: ToolDenied["reason"], except?: Ulid): NewEvent[] => openCalls(record).filter(({ id }) => id !== except).map(({ id }) => denied(record.id, id, reason));

/** The counter is used up. A message of a person that waits already is what sets it back, so the work goes on at once. */
export function limitReached(record: SessionRecord, received: number): NewEvent[] {
  const last = record.steps.at(-1);
  const waits = deliverable(record, received).some((input) => isByAPerson(input) && (last?.failure !== undefined || !last?.inputs.includes(input)));
  return [paused(record.id, "step_limit"), ...(waits ? [{ type: "session.resumed", actor: KERNEL_ACTOR, session: record.id, data: { cause: "input" } } satisfies NewEvent] : [])];
}

/**
 * Closes the calls of every session and pauses those that ran. Calls run one after the other, so only the first open one
 * can have begun. A query that waits for a person is such a call, too, and nobody may confirm it any more (RUN-06).
 */
export function closingOf({ sessions }: SessionsState, received: number, reason: "aborted" | "interrupted"): NewEvent[] {
  return [...sessions.values()].flatMap((record) => {
    const [first] = openCalls(record);
    const calls = first ? [failed(record.id, first.id, reason), ...denyRest(record, "interrupted", first.id)] : [];
    const ran = !record.ended && (standingOf(record, received).state === "running" || (first && record.pause?.reason === "query_confirmation"));
    return ran ? [...calls, paused(record.id, "restart")] : calls;
  });
}

/** After MODEL has closed the requests and WORK the commands (RUN-27). */
export const recoverSessions = (received: number): Recovery => ({ name: "sessions", order: 50, closing: (tx) => { tx.append(...closingOf(tx.of(sessionsState), received, "interrupted")); } });
