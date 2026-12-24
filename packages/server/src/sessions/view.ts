// SPDX-License-Identifier: AGPL-3.0-only

// What the commands of RUN answer: the shapes that READ gives, made from what is known at the commit.

import { type LoopOptions, type SessionRecord, activityOf, headOf, planInForce, plansOf, roleUsage, sessionsState, waitingOf } from "@keraia/host";
import type { Projection } from "@keraia/kernel/core";
import { DocumentView, type ReadText, documentState, labelClaims, unboundMarks } from "@keraia/kernel/document";
import type { Actor, BlobRef, LedgerEvent, ProjectConfig, RoleBinding, Slug, Ulid } from "@keraia/schema";
import type { Actor as ActorView, DocumentSummary, Plan, Session, SessionSummary, WorkText } from "../contract/index.ts";
import { type State, cursorOf } from "../ports/index.ts";
import { displayText } from "../text.ts";

export interface Viewing {
  readonly state: State;
  readonly read: ReadText;
  readonly loop: Pick<LoopOptions, "limits" | "received">;
  readonly models: ProjectConfig["models"];
}

const textOf = (read: ReadText, blob: BlobRef) => displayText(read(blob) ?? "");
const workOf = (read: ReadText, blob: BlobRef): WorkText => {
  const text = read(blob) ?? "";
  return { channel: "work", verified: false, text: displayText(text), marks: unboundMarks(text), truncated: false };
};

const actorView = (actor: Actor): ActorView => JSON.parse(JSON.stringify(actor), (_, value: unknown) => (typeof value === "string" ? displayText(value) : value)) as ActorView;
const bindingView = (binding: RoleBinding) => JSON.parse(JSON.stringify(binding), (key, value: unknown) => (typeof value === "string" && key !== "weights" ? displayText(value) : value)) as Session["roles"]["generator"];

export function sessionSummary({ state, loop }: Pick<Viewing, "state" | "loop">, id: Ulid): SessionSummary {
  const sessions = state.of(sessionsState);
  const { document, startedAt, ended, parent, asker } = sessions.sessions.get(id)!;
  const { state: standing, pausedFor } = activityOf(state, id, loop)!;
  return {
    session: id, document, branch: headOf(sessions, id).id, state: standing, ...(pausedFor && { pausedFor }), startedAt, ...(ended && { endedAt: ended.at }), ...(parent && !parent.isBranch && { continues: parent.session }), ...(asker && { askedBy: { ...asker } }),
  };
}

export function sessionView(viewing: Viewing, id: Ulid): Session {
  const { state, read, loop, models } = viewing;
  const sessions = state.of(sessionsState);
  const record = sessions.sessions.get(id)!;
  const { roles, tools, sandbox, autoConfirmPlan } = record.started!;
  const { turn, steps, pendingChecks } = activityOf(state, id, loop)!;
  return {
    ...sessionSummary(viewing, id), cursor: cursorOf(state.head), ...(turn && { turn }), steps,
    autoConfirmPlan: autoConfirmPlan === true && !record.ended && ![...sessions.plans.values()].some(({ session }) => session === id),
    awaiting: awaiting(viewing, record),
    pendingInputs: waitingOf(record, loop.received).map(({ id: input, mode, at, text }) => ({ input, mode, receivedAt: at, text: textOf(read, text) })), pendingChecks, live: null,
    roles: { generator: bindingView(roles.generator), ...(roles.colleague && { colleague: bindingView(roles.colleague) }), extractor: bindingView(roles.extractor), checker: bindingView(roles.checker), auditor: bindingView(roles.auditor) },
    tools: tools.names.map(displayText), sandbox, usage: roleUsage(state, models, ({ session: by }) => by === id || (by !== undefined && sessions.sessions.get(by)?.asker?.session === id)),
  };
}

function awaiting({ state, read }: Viewing, { id, pause, ended }: SessionRecord): Session["awaiting"] {
  const sessions = state.of(sessionsState);
  if (ended) return null;
  if (pause?.reason === "plan_confirmation") {
    const plan = plansOf(sessions, id).at(-1);
    return plan ? { kind: "plan", plan: plan.id } : null;
  }
  const question = pause?.reason === "escalation" && pause.escalation !== undefined ? sessions.questions.get(pause.escalation) : undefined;
  if (!question) return null;
  const { escalation, session, kind, message, options, claim, raisedAt } = question;
  return { kind: "escalation", escalation: { escalation, session, kind, message: workOf(read, message), options: options.map((option) => workOf(read, option)), ...(claim && { claim }), state: "open", raisedAt } };
}

export function planView(state: State, id: Ulid, session: Ulid): Plan {
  const sessions = state.of(sessionsState);
  const { data: { plan, document, version, question, scope, outline }, by, confirmations } = sessions.plans.get(id)!;
  const confirmed = confirmations.at(-1);
  const isLast = (confirmed ? planInForce(sessions, session)?.id : plansOf(sessions, session).at(-1)?.id) === id;
  return {
    plan, document, version, state: !isLast ? "superseded" : confirmed ? "confirmed" : "proposed", question: displayText(question),
    scope: { ...scope, include: scope.include.map(displayText), exclude: scope.exclude.map(displayText) }, outline: outline.map(({ section, title }) => ({ section, title: displayText(title) })),
    proposedBy: actorView(by), ...(confirmed && { confirmedBy: actorView(confirmed.by) }), auto: confirmed?.auto ?? false, cursor: cursorOf(state.head),
  };
}

/** Of every document: open items of the queue, the last change, and whether it is submitted or released. */
const standing: Projection<{ readonly items: Map<Ulid, LedgerEvent<"queue.item_created">>; readonly changed: Map<Slug, string>; readonly released: Set<string> }> = {
  init: () => ({ items: new Map(), changed: new Map(), released: new Set() }),
  on: {
    "queue.item_created": ({ items }, event) => { items.set(event.data.item, event); },
    "human.decided": ({ items }, { data }) => { if ("item" in data && data.item !== undefined) items.delete(data.item); },
    "document.created": ({ changed }, { ts, data }) => { changed.set(data.document, ts); },
    "claim.asserted": ({ changed }, { ts, data }) => { changed.set(data.document, ts); },
    "document.submitted": ({ changed, released }, { ts, data }) => {
      changed.set(data.document, ts);
      released.delete(data.document);
    },
    "document.branch_selected": ({ changed, released }, { ts, data }) => {
      changed.set(data.document, ts);
      released.delete(data.document);
    },
    "release.signed": ({ changed, released }, { ts, data }) => {
      changed.set(data.document, ts);
      released.add(data.document);
    },
  },
};

export function documentSummary(state: State, document: Slug, head: SessionRecord): DocumentSummary {
  const view = new DocumentView(state.of(documentState), head.id, () => undefined);
  const { items, changed, released } = state.of(standing);
  const labels = { verified: 0, rejected: 0, unverified: 0, accepted_unverified: 0, authorial: 0, pending: 0 };
  for (const { result } of labelClaims(view).values()) if (result.label !== "none") labels[result.label] += 1;
  return {
    document, title: displayText(view.title), language: view.language, branch: head.id, state: released.has(document) ? "released" : head.submitted ? "submitted" : "draft", labels,
    openQueue: [...items.values()].filter((event) => event.data.document === document && view.has(event)).length, updatedAt: changed.get(document) ?? head.startedAt,
  };
}
