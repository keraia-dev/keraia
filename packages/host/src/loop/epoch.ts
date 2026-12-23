// SPDX-License-Identifier: AGPL-3.0-only

import { KERNEL_ACTOR } from "@keraia/kernel/core";
import { type DocumentState, DocumentView, type ReadText, documentState, readFrom } from "@keraia/kernel/document";
import type { ModelRequest, ProviderFailure } from "@keraia/providers";
import type { EventData, NewEvent, Ulid } from "@keraia/schema";
import type { Transaction } from "../ports.ts";
import { type DigestInput, digestOf } from "./digest.ts";
import { type SessionRecord, type SessionsState, isHeard, planInForce, sessionsState } from "./state.ts";

type Reason = SessionRecord["epoch"]["reason"];

const event = (tx: Transaction, session: Ulid, epoch: number, reason: Reason, digest: string): NewEvent => (
  { type: "context.epoch_started", actor: KERNEL_ACTOR, session, data: { epoch, reason, digest: tx.kernel.blobs.put(digest, { class: "model_traffic", sources: [] }) } }
);

/** The digest of a session at the position of these states. */
export const digestAt = (sessions: SessionsState, documents: DocumentState, session: Ulid, read: ReadText, plan?: DigestInput["plan"]): string => digestOf({
  sessions, view: new DocumentView(documents, session, read), record: sessions.sessions.get(session)!, read: (blob) => read(blob) ?? "(not at hand)", ...(plan && { plan }),
});

/** A new epoch with a digest of what the ledger says before this command. Only when every call is closed. `plan` is one that this command confirms. */
export const epochEvent = (tx: Transaction, record: SessionRecord, reason: Reason, plan?: DigestInput["plan"]): NewEvent =>
  event(tx, record.id, record.epoch.number + 1, reason, digestAt(tx.of(sessionsState), tx.of(documentState), record.id, readFrom(tx.kernel.blobs), plan));

/** The first epoch of a session that goes on from another one, with that history. The ledger does not have the session yet. */
export function openingEpoch(tx: Transaction, session: Ulid, started: EventData<"session.started">, parent: NonNullable<SessionRecord["parent"]>): NewEvent {
  const [sessions, documents] = [tx.of(sessionsState), tx.of(documentState)];
  const { document, policy, roles, prompts } = started;
  const seq = tx.head.seq + 1;
  const record: SessionRecord = {
    id: session, document, seq, startedAt: "", started, parent, broken: -1, epoch: { number: 0, seq, reason: "session_continued" }, waiting: [], steps: [], used: 0, submitted: false, refused: 0, told: { checks: seq, changes: seq },
  };
  return event(tx, session, 0, "session_continued", digestAt(
    { ...sessions, sessions: new Map([...sessions.sessions, [session, record]]) }, { ...documents, sessions: new Map([...documents.sessions, [session, { document, parent, policy, auditor: roles.auditor, prompts }]]) }, session, readFrom(tx.kernel.blobs),
  ));
}

/** Why the next request cannot simply go on from the last one. */
export function dueEpoch(tx: Pick<Transaction, "of">, record: SessionRecord): "refusal" | "plan_changed" | undefined {
  const { answer } = record.steps.at(-1) ?? {};
  if (answer?.stop === "refusal" && answer.seq > record.epoch.seq) return "refusal";
  return (planInForce(tx.of(sessionsState), record.id)?.confirmed.seq ?? -1) > record.epoch.seq ? "plan_changed" : undefined;
}

// ---- size

const CHARS_PER_TOKEN = 3.5;
const RESERVE = 16_000;

/** What the provider counted for the last answer, plus what came after it. Characters where that is not known, or says less. */
export function tokensOf(request: ModelRequest, record: SessionRecord): number {
  const tokens = (value: unknown) => Math.ceil(JSON.stringify(value).length / CHARS_PER_TOKEN);
  const byCharacters = tokens({ ...request, messages: request.messages.map((message) => ("native" in message ? { ...message, native: undefined } : message)) });
  const last = record.steps.at(-1);
  if (!last?.answer?.tokens || last.asked < record.epoch.seq) return byCharacters;
  const at = request.messages.findLastIndex(({ role }) => role === "assistant");
  return Math.max(byCharacters, last.answer.tokens + tokens(request.messages.slice(at + 1)));
}

/** Above this the conversation begins anew. A small window keeps at least half for it. */
export const thresholdOf = (window: number): number => window - Math.min(window / 2, Math.max(window * 0.15, RESERVE));

/** Whether another epoch can make the request smaller: only what was said in this one goes. */
export const hasContent = ({ steps, epoch }: SessionRecord): boolean => steps.some((step) => step.asked > epoch.seq && isHeard(step));

const TOO_LONG = /too (?:long|large|many tokens)|context (?:length|window|size)|maximum[^.]{0,40}(?:tokens|length)|at least \d+ tokens/i;
export const isTooLong = ({ kind, status, detail }: ProviderFailure): boolean => kind === "invalid_request" && (status === 413 || TOO_LONG.test(detail));
