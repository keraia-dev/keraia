// SPDX-License-Identifier: AGPL-3.0-only

// How a question to a colleague stands, read from the ledger alone: whether it is being answered, and how that ended.

import type { Actor, BlobRef, ModelError, SourceId, Ulid } from "@keraia/schema";
import { type PauseReason, type SessionRecord, type SessionsState, isByAPerson, isFinal, isHeard, lineageOf, standingOf } from "../loop/state.ts";

type Model = Extract<Actor, { kind: "model" }>;

export interface Exchange {
  readonly conversation: Ulid;
  /** The colleague still works on it. */
  readonly isOpen: boolean;
  /** Its last word. Otherwise the texts are what it had said until then. */
  readonly isAnswered: boolean;
  readonly texts: readonly BlobRef[];
  /** Every source whose words these texts may repeat. */
  readonly sources: readonly SourceId[];
  /** Who has answered. */
  readonly by?: Model;
  /** Why there is no answer. */
  readonly pause?: PauseReason;
  readonly failure?: ModelError;
  /** A person has said something in this conversation before it was answered. */
  readonly hasPerson: boolean;
}

/** `undefined` if nothing came of the question: no conversation has it. */
export function exchangeOf(sessions: SessionsState, invocation: Ulid, received: number): Exchange | undefined {
  const conversation = sessions.conversations.get(invocation);
  const record = conversation === undefined ? undefined : sessions.sessions.get(conversation);
  if (conversation === undefined || !record) return undefined;
  const standing = standingOf(record, received);
  const first = record.steps.findIndex(({ inputs }) => inputs.some(({ asked }) => asked === invocation));
  const turn = record.steps[first]?.turn;
  const steps = first === -1 ? [] : record.steps.filter((step, at) => at >= first && step.turn === turn);
  const last = steps.at(-1);
  const isOpen = standing.state === "running" && (turn === undefined || standing.turn === turn);
  const isAnswered = !isOpen && isFinal(last);
  const heard = isAnswered ? [last!] : steps.filter(isHeard);
  const by = heard.findLast(({ answer }) => answer)?.answer?.author;
  return {
    conversation, isOpen, isAnswered, texts: heard.flatMap(({ text }) => text ?? []),
    sources: [...new Set(heard.flatMap(({ answer }) => (answer && "sources" in answer.raw ? answer.raw.sources : [])))],
    ...(by && { by }), ...(!isAnswered && record.pause && { pause: record.pause.reason }), ...(!isAnswered && last?.failure && { failure: last.failure.error }),
    hasPerson: record.steps.slice(0, last ? record.steps.indexOf(last) + 1 : 0).some(({ inputs }) => inputs.some(isByAPerson)),
  };
}

/** Every text that the colleague was sent by the kernel: the questions, and what its calls have brought. */
export const shownIn = ({ steps }: SessionRecord): BlobRef[] =>
  steps.flatMap(({ inputs, invocations }) => [...inputs.flatMap(({ asked, text }) => (asked === undefined ? [] : [text])), ...invocations.flatMap(({ end }) => end?.content ?? [])]);

/** The questions of this turn of the writer that were let through and are over, in their order. Calls of the same answer that have yet to run are none. */
export const questionsIn = ({ steps, turn }: SessionRecord): Ulid[] =>
  steps.flatMap(({ invocations }) => invocations).filter(({ tool, seq, end }) => tool === "ask_colleague" && seq > (turn?.since ?? -1) && end && end.how !== "denied").map(({ id }) => id);

/** Whether a person has stopped the colleague since the turn of the writer began. */
export const wasStopped = ({ sessions, conversations }: SessionsState, record: SessionRecord, questions: readonly Ulid[]): boolean =>
  questions.some((question) => (sessions.get(conversations.get(question) ?? "")?.stopped ?? -1) > (record.turn?.since ?? -1));

/** The last conversation of this history, if its last question came from here and not from another branch that has it as well. */
export function lastConversation(sessions: SessionsState, session: Ulid): SessionRecord | undefined {
  const until = new Map(lineageOf(sessions, session).map(({ record, until: limit }) => [record.id, limit]));
  const last = [...sessions.conversations].findLast(([question]) => {
    const { session: asker, invocation } = sessions.invocations.get(question)!;
    return invocation.seq <= (until.get(asker) ?? -1);
  });
  if (!last) return undefined;
  const isShared = [...sessions.conversations].findLast(([, conversation]) => conversation === last[1])![0] !== last[0];
  return isShared ? undefined : sessions.sessions.get(last[1]);
}
