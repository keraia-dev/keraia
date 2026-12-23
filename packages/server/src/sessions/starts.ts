// SPDX-License-Identifier: AGPL-3.0-only

// How sessions and branches begin. A document has one line of sessions per branch, and each session has at most one that
// goes on from it, so two generators never write on one branch (RUN-19, RUN-20).

import { type SessionRecord, activeHead, hasOpenRequest, headOf, isSettledAt, lineageOf, openCalls, openingEpoch, sessionsState } from "@keraia/host";
import { KERNEL_ACTOR, newUlid } from "@keraia/kernel/core";
import type { Actor, EventData, NewEvent, Slug, Ulid } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { Body } from "../contract/index.ts";
import type { CommandBody, CommandHandler, Routes, State, Transaction } from "../ports/index.ts";
import type { SessionDesk } from "./desk.ts";
import { type Offer, offer, rolesOf, startedData } from "./settings.ts";
import { sessionIn } from "./turns.ts";
import { type Viewing, documentSummary, sessionView } from "./view.ts";

interface Prepared { readonly session: Ulid; readonly offered: Offer }

/** The session a new one goes on from. Asked before anything is stopped and again at the commit. */
function predecessor(state: State, { document, continues }: Pick<Body<"createSession">, "document" | "continues">): SessionRecord | undefined {
  const sessions = state.of(sessionsState);
  const head = activeHead(sessions, document);
  if (continues === undefined) {
    if (head && !head.ended) throw refuse("session_active", { session: head.id });
    return head;
  }
  const named = sessions.sessions.get(continues);
  if (!named || named.document !== document) throw refuse("invalid_request", { fields: [{ path: "/continues", problem: "is not a session of this document" }] });
  if (named.asker) throw refuse("invalid_request", { fields: [{ path: "/continues", problem: "is a conversation with a colleague, and nobody continues that" }] });
  if (named.next !== undefined) throw refuse("branch_changed", { branch: headOf(sessions, named.id).id });
  return named;
}

/** Conversations of this session that have not ended. They end with it: nobody waits for their answers any more. */
const conversationsOf = (state: State, session: Ulid): SessionRecord[] => [...state.of(sessionsState).sessions.values()].filter(({ asker, started, ended }) => asker?.session === session && started && !ended);

const EVENTS_BYTES = 1;

export function startRoutes(desk: SessionDesk): Pick<Routes, "createSession" | "branchSession" | "selectBranch"> {
  const { core, clock, random, journal, history, loop, options, secrets, read, site } = desk;
  const viewing = (state: State): Viewing => ({ state, read, loop: options, models: site.config.models });
  const isLive = (session: Ulid) => journal.read((state) => state.of(sessionsState).sessions.get(session)?.ended === undefined);

  async function prepared(choice: Parameters<typeof offer>[2]): Promise<Prepared> {
    const offered = await offer(core, loop, choice);
    const session = newUlid({ now: () => clock.now(), random });
    secrets.keep(session, choice, isLive);
    desk.isOurs(session);
    return { session, offered };
  }

  const begin = (tx: Transaction, { session, offered }: Prepared, actor: Actor, more: Pick<EventData<"session.started">, "document" | "autoConfirmPlan">, before: { parent: SessionRecord; seq?: number } | undefined, first: readonly NewEvent[]): void => {
    const { settings, started } = startedData(tx, core, offered, more);
    const isBranch = before?.seq !== undefined;
    // Up to the event that stands directly before `session.started`.
    const parent = before && { session: before.parent.id, seq: before.seq ?? tx.head.seq + first.length + settings.length, isBranch };
    const data = parent && !isBranch ? { ...started, continues: { session: parent.session, seq: parent.seq } } : started;
    tx.append(
      ...first, ...settings, { type: "session.started", actor, session, data },
      parent ? openingEpoch(tx, session, data, parent) : { type: "context.epoch_started", actor: KERNEL_ACTOR, session, data: { epoch: 0, reason: "session_started" } },
    );
  };
  const answer = (state: State, events: readonly { type: string; session?: Ulid }[]): CommandBody<"createSession"> => ({ session: sessionView(viewing(state), events.find(({ type }) => type === "session.started")!.session!) });

  const createSession: CommandHandler<"createSession", Prepared> = {
    async prepare({ body }) {
      if (core.life.yields("requests")) throw refuse("overloaded");
      const before = journal.read((state) => { const found = predecessor(state, body); return found && { id: found.id, isLive: !found.ended }; });
      const made = await prepared(body.roles ?? {});
      if (before?.isLive) {
        const goOn = [await loop.halt(before.id)];
        // Now it asks nobody any more, so these are all.
        for (const { id } of journal.read((state) => conversationsOf(state, before.id))) goOn.push(await loop.halt(id));
        // The commit follows at once. If it is refused, the old session was stopped for nothing and goes on.
        void clock.turn().then(() => { for (const go of goOn) go(); });
      }
      return made;
    },
    holds: ({ offered }) => offered.of === site.config,
    decide(tx, { body, actor }, made) {
      const before = predecessor(tx, body);
      // Somebody let it go on in between, or another session took its place.
      const ending = before && !before.ended ? [...conversationsOf(tx, before.id), before] : [];
      if (ending.some((record) => openCalls(record).length > 0 || hasOpenRequest(record))) throw refuse("session_active", { session: before!.id });
      const ended = ending.map(({ id }): NewEvent => ({ type: "session.ended", actor: KERNEL_ACTOR, session: id, data: { reason: "superseded" } }));
      begin(tx, made, actor, { document: body.document, ...(body.autoConfirmPlan && { autoConfirmPlan: true }) }, before && { parent: before }, ended);
      return undefined;
    },
    answer: (events, state) => answer(state, events),
  };

  const branchSession: CommandHandler<"branchSession", Prepared> = {
    // Its models have seen all that the branch begins with. The project may have others by now, and only a person moves a document to them.
    prepare: ({ params }) => prepared(journal.read((state) => rolesOf(state, splittable(state, params.session).id))),
    holds: ({ offered }) => offered.of === site.config,
    decide(tx, { params, body: { from }, actor }, made) {
      const parent = splittable(tx, params.session);
      if (!isBranchPoint(tx, parent.id, from)) throw refuse("not_branchable");
      begin(tx, made, actor, { document: parent.document }, { parent, seq: from }, [{ type: "session.branched", actor, session: made.session, data: { document: parent.document, parent: parent.id, from } }]);
      return undefined;
    },
    answer: (events, state) => answer(state, events),
  };

  /** A conversation has no text of its own that could go another way. */
  function splittable(state: State, id: Ulid): SessionRecord {
    const record = sessionIn(state, id);
    if (record.asker) throw refuse("not_branchable");
    return record;
  }

  /** The end of a command of this history at which nothing was on its way. */
  function isBranchPoint(tx: Transaction, session: Ulid, from: number): boolean {
    const [event] = from > tx.head.seq ? [] : history.after(from - 1, EVENTS_BYTES);
    if (!event?.session || (event.command && event.command.index < event.command.count - 1)) return false;
    const sessions = tx.of(sessionsState);
    return lineageOf(sessions, session).some(({ record, until }) => record.id === event.session && from <= until) && isSettledAt(sessions, session, from);
  }

  const selectBranch: CommandHandler<"selectBranch"> = {
    decide(tx, { params: { document }, body: { branch, expected }, actor }) {
      const { active, wanted } = branches(tx, document, branch);
      if (wanted.id === active.id) return { changed: false, body: { document: documentSummary(tx, document, active) } };
      if (expected !== active.id) throw refuse("branch_changed", { branch: active.id });
      tx.append({ type: "document.branch_selected", actor, data: { document, branch: wanted.id } });
      return undefined;
    },
    answer: (_, state, { params: { document } }) => ({ document: documentSummary(state, document, activeHead(state.of(sessionsState), document)!) }),
  };

  function branches(state: State, document: Slug, branch: Ulid): { active: SessionRecord; wanted: SessionRecord } {
    const sessions = state.of(sessionsState);
    const active = activeHead(sessions, document);
    const named = sessions.sessions.get(branch);
    // A conversation is no branch, and nobody makes it the document.
    if (!active || !sessions.documents.has(document) || named?.document !== document || named.asker) throw refuse("not_found");
    return { active, wanted: headOf(sessions, branch) };
  }

  return { createSession: { command: createSession }, branchSession: { command: branchSession }, selectBranch: { command: selectBranch } };
}
