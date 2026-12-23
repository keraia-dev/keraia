// SPDX-License-Identifier: AGPL-3.0-only

// What a person does to a running session: says something, stops it, lets it go on, answers. Every command looks at the
// ledger at the moment of its commit, so the order of two of them is the order in which they were recorded.

import { type SessionRecord, denyRest, failed, headOf, linksOf, openCalls, paused, sessionsState, standingOf, waitingOf } from "@keraia/host";
import { KERNEL_ACTOR, jcs } from "@keraia/kernel/core";
import { documentState } from "@keraia/kernel/document";
import type { Handle, HandleTarget, NewEvent, Ulid } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { CommandOperation } from "../contract/index.ts";
import type { CommandBody, CommandHandler, Routes, State, Transaction } from "../ports/index.ts";
import { displayText } from "../text.ts";
import type { SessionDesk } from "./desk.ts";
import { sessionSummary } from "./view.ts";

type Handler<Op extends CommandOperation, P = undefined> = CommandHandler<Op, P>;

const resumed = (session: Ulid, cause: Extract<NewEvent, { type: "session.resumed" }>["data"]["cause"]): NewEvent => ({ type: "session.resumed", actor: KERNEL_ACTOR, session, data: { cause } });

/** A session that a command names. One that has ended takes nothing any more. */
export function sessionIn(state: State, id: Ulid): SessionRecord {
  const record = state.of(sessionsState).sessions.get(id);
  if (!record?.started) throw refuse("not_found");
  return record;
}
export function liveIn(state: State, id: Ulid): SessionRecord {
  const record = sessionIn(state, id);
  if (record.ended) throw refuse("session_ended");
  return record;
}

/** The same address keeps its handle. */
function handleOf(tx: Transaction, target: HandleTarget): Handle {
  const wanted = jcs(target);
  for (const [handle, { target: known }] of tx.of(documentState).handles) if (known.kind === target.kind && jcs(known) === wanted) return handle;
  return tx.kernel.handles.next("s");
}

export function turnRoutes(desk: SessionDesk): Pick<Routes, "sendInput" | "abortTurn" | "resumeSession" | "decideQuery" | "answerEscalation"> {
  const { loop, life, limits, received, isCurrent } = desk;
  const summaryOf = (state: State, id: Ulid): CommandBody<"abortTurn"> => ({ session: sessionSummary({ state, loop: desk.options }, id) });

  const sendInput: Handler<"sendInput", Awaited<ReturnType<typeof linksOf>>> = {
    async prepare({ params, body }) {
      // The first that gives way under load. Nothing that was accepted is refused later (LIFE-10).
      if (life.yields("requests")) throw refuse("overloaded");
      await isCurrent((state) => liveIn(state, params.session).id);
      return linksOf(body.text);
    },
    decide(tx, { params: { session }, body: { text, mode }, actor }, links) {
      const record = liveIn(tx, session);
      const limit = limits.published.pendingInputs;
      if (waitingOf(record, received).filter(({ origin }) => origin === "user").length >= limit) throw refuse("input_queue_full", { limit });
      const targets = links.map((target): NewEvent => ({ type: "handle.issued", actor: KERNEL_ACTOR, session, data: { handle: handleOf(tx, target), document: record.document, target } }));
      tx.append({ type: "input.received", actor, session, data: { text: tx.kernel.blobs.put(text, { class: "chat" }), mode, origin: "user" } }, ...targets);
      if (record.pause && blockedBy(record) === null) tx.append(resumed(session, "input"));
      return undefined;
    },
    answer: (events, state, { params }) => ({ input: events.find(({ type }) => type === "input.received")!.id, blockedBy: blockedBy(sessionIn(state, params.session)) }),
  };

  const abortTurn: Handler<"abortTurn"> = {
    evenReadOnly: true,
    decide(tx, { params: { session }, body: { turn } }) {
      const record = sessionIn(tx, session);
      const standing = standingOf(record, received);
      const isAsking = standing.state === "paused" && standing.reason === "query_confirmation" && record.turn?.id === turn;
      if (!isAsking && !(standing.state === "running" && standing.turn === turn)) return { changed: false, body: summaryOf(tx, session) };
      if (life.status.state === "read_only") {
        loop.interrupt(session);
        return { changed: true, body: summaryOf(tx, session) };
      }
      // A query that nobody has let go has no driver that would close it.
      const [asked] = isAsking ? openCalls(record) : [];
      tx.append(...(asked ? [failed(session, asked.id, "aborted"), ...denyRest(record, "interrupted", asked.id)] : []), paused(session, "user"));
      return undefined;
    },
    committed: (_, { params }) => loop.interrupt(params.session),
    answer: (_, state, { params }) => summaryOf(state, params.session),
  };

  const resumeSession: Handler<"resumeSession"> = {
    prepare: async ({ params }) => { await isCurrent((state) => liveIn(state, params.session).id); return undefined; },
    decide(tx, { params: { session } }) {
      const { pause } = liveIn(tx, session);
      if (!pause) return { changed: false, body: summaryOf(tx, session) };
      // These wait for an answer or for other words: going on without either would only bring the same again.
      if (NEEDS_WORDS.has(pause.reason)) throw refuse("session_busy", { session });
      tx.append(resumed(session, pause.reason === "restart" ? "restart" : "user"));
      return undefined;
    },
    answer: (_, state, { params }) => summaryOf(state, params.session),
  };

  const decideQuery: Handler<"decideQuery"> = {
    prepare: async ({ params }) => { await isCurrent((state) => liveIn(state, params.session).id); return undefined; },
    decide(tx, { params: { session, invocation }, body: { send } }) {
      const record = liveIn(tx, session);
      const call = tx.of(sessionsState).invocations.get(invocation);
      if (call?.session !== session) throw refuse("not_found");
      // Only exactly this call, and only once: after a stop or a restart it has ended (RUN-06).
      if (record.pause?.reason !== "query_confirmation" || openCalls(record)[0]?.id !== invocation) throw refuse("already_answered", {});
      if (!send) tx.append({ type: "tool.denied", actor: KERNEL_ACTOR, session, data: { invocation, reason: "query_rejected" } });
      tx.append(resumed(session, send ? "query_confirmed" : "user"));
      return undefined;
    },
    answer: (_, state, { params }) => summaryOf(state, params.session),
  };

  const answerEscalation: Handler<"answerEscalation"> = {
    prepare: async ({ params }) => { await isCurrent((state) => asker(state, params.escalation).id); return undefined; },
    decide(tx, { params: { escalation }, body: { text, option }, actor }) {
      const { id: session, pause } = asker(tx, escalation);
      const { blobs } = tx.kernel;
      const { answer, options } = tx.of(sessionsState).questions.get(escalation)!;
      if (answer) throw refuse("already_answered", { answer: displayText(blobs.getText(answer)) });
      if (option !== undefined && !options[option]) throw refuse("invalid_request", { fields: [{ path: "/option", problem: `there are ${options.length} options` }] });
      const said = option === undefined ? text : `Option ${option + 1}: ${blobs.getText(options[option]!)}\n${text}`;
      tx.append(
        { type: "escalation.answered", actor, session, data: { escalation, answer: blobs.put(text, { class: "chat" }), ...(option !== undefined && { option }) } },
        { type: "input.received", actor, session, data: { text: blobs.put(said, { class: "chat" }), mode: "steer", origin: "escalation_answer" } },
      );
      if (pause?.escalation === escalation) tx.append(resumed(session, "escalation_answered"));
      return undefined;
    },
    answer: (events, state, { params }) => summaryOf(state, events[0]?.session ?? asker(state, params.escalation).id),
  };

  return { sendInput: { command: sendInput }, abortTurn: { command: abortTurn }, resumeSession: { command: resumeSession }, decideQuery: { command: decideQuery }, answerEscalation: { command: answerEscalation } };
}

const NEEDS_WORDS = new Set(["escalation", "plan_confirmation", "query_confirmation", "refusal"]);

/** Only an open question holds a message back. A plan does not: the message may be what is wrong with it (RUN-03). */
export const blockedBy = ({ pause }: SessionRecord): "escalation" | "query" | null => (pause?.reason === "escalation" ? "escalation" : pause?.reason === "query_confirmation" ? "query" : null);

/** The question has moved along with whoever went on from the session that asked it (RUN-05, RUN-19). */
function asker(state: State, escalation: Ulid): SessionRecord {
  const sessions = state.of(sessionsState);
  const question = sessions.questions.get(escalation);
  if (!question) throw refuse("not_found");
  return liveIn(state, headOf(sessions, question.session).id);
}
