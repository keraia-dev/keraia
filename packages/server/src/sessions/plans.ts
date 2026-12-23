// SPDX-License-Identifier: AGPL-3.0-only

import { afterConfirmation, epochEvent, hasOpenRequest, headOf, nextVersion, openCalls, planInForce, plansOf, sessionsState, standingOf } from "@keraia/host";
import { KERNEL_ACTOR, jcs, newUlid } from "@keraia/kernel/core";
import { documentState } from "@keraia/kernel/document";
import type { EventData, NewEvent, Ulid } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { CommandHandler, Routes, State } from "../ports/index.ts";
import type { SessionDesk } from "./desk.ts";
import { blockedBy, liveIn } from "./turns.ts";
import { planView } from "./view.ts";

/** The session that works under this plan now. */
function workerOf(state: State, plan: Ulid) {
  const sessions = state.of(sessionsState);
  const found = sessions.plans.get(plan);
  if (!found) throw refuse("not_found");
  return liveIn(state, headOf(sessions, found.session).id);
}

export function planRoutes({ site, received, isCurrent }: SessionDesk): Pick<Routes, "confirmPlan"> {
  const confirmPlan: CommandHandler<"confirmPlan"> = {
    prepare: async ({ params }) => { await isCurrent((state) => workerOf(state, params.plan).id); return undefined; },
    decide(tx, { params, body, actor }) {
      const record = workerOf(tx, params.plan);
      const sessions = tx.of(sessionsState);
      const { id: session } = record;
      const proposal = sessions.plans.get(params.plan)!;
      const newest = plansOf(sessions, session).at(-1)!;
      const inForce = planInForce(sessions, session);
      // The kernel has confirmed this one for somebody who did not want to be asked. Who reads it now signs it, because the
      // document bears its title and nobody has answered for that yet. The work goes on under the plan in force.
      const isUnread = proposal.confirmations.length > 0 && proposal.confirmations.every(({ auto }) => auto) && !tx.of(documentState).planSignatures.some(({ data }) => data.plan === proposal.id);
      if (isUnread && body.question === undefined && body.scope === undefined && body.outline === undefined) {
        tx.append({ type: "human.decided", actor, session, data: { decision: "sign_plan", plan: proposal.id } });
        return undefined;
      }
      // The order of the ledger decides. Nobody confirms a plan that was not on their screen (RUN-07).
      if (proposal.confirmations.length > 0 || newest.id === inForce?.id) throw refuse("plan_already_confirmed", { plan: inForce?.id ?? proposal.id });
      if (newest.id !== proposal.id) throw refuse("plan_superseded", { plan: newest.id });

      const { question, scope, outline } = proposal.data;
      const wanted = { question: body.question ?? question, scope: body.scope ?? scope, outline: body.outline ?? outline } as Pick<EventData<"plan.recorded">, "question" | "scope" | "outline">;
      if (new Set(wanted.outline.map(({ section }) => section)).size < wanted.outline.length) throw refuse("invalid_request", { fields: [{ path: "/outline", problem: "two sections have the same name" }] });
      const isEdited = jcs(wanted) !== jcs({ question, scope, outline });
      const plan = isEdited ? newUlid(tx.kernel.runtime) : proposal.id;
      const content = { plan, ...wanted };
      tx.append(
        ...(isEdited ? [{ type: "plan.recorded", actor, session, data: { ...content, document: record.document, version: nextVersion(tx, record) } } satisfies NewEvent] : []),
        { type: "plan.confirmed", actor, session, data: { plan, auto: false } },
        ...(site.policy.human.sign_plan ? [{ type: "human.decided", actor, session, data: { decision: "sign_plan", plan } } satisfies NewEvent] : []),
        ...afterConfirmation(tx, record, content, isEdited),
      );
      const isRunning = standingOf(record, received).state === "running";
      // While something runs under the old plan the loop closes it first, and the epoch follows then (RUN-10).
      if (!isRunning && openCalls(record).length === 0 && !hasOpenRequest(record)) tx.append(epochEvent(tx, record, "plan_changed", wanted));
      // A question of the agent stays open until it is answered.
      if (!isRunning && blockedBy(record) === null) tx.append({ type: "session.resumed", actor: KERNEL_ACTOR, session, data: { cause: "plan_confirmed" } });
      return undefined;
    },
    answer(events, state) {
      const [plan] = events.flatMap((event) => (event.type === "plan.confirmed" ? [event.data.plan] : event.type === "human.decided" && event.data.decision === "sign_plan" ? [event.data.plan] : []));
      return { plan: planView(state, plan!, events[0]!.session!) };
    },
  };
  return { confirmPlan: { command: confirmPlan } };
}
