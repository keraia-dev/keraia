// SPDX-License-Identifier: AGPL-3.0-only

// What may be recorded without a request of a person. What a request may record is in the contract (`x-keraia-events`).

import { EVENT_TYPES, type EventType, type NewEvent } from "@keraia/schema";
import type { Transaction } from "../ports/index.ts";

/** Says what is wrong with an event, or nothing. */
type Rule = (event: NewEvent) => string | undefined;

/**
 * Events that say a person did something, whoever is named as their actor. `glossary.updated` is not here, because the
 * kernel counts a change of the glossary only if its actor is a person, and the writer refuses that actor here.
 */
const ACTS_OF_A_PERSON: ReadonlySet<EventType> = new Set<EventType>(["human.decided", "release.signed", "document.branch_selected", "escalation.answered"]);

/** For work the server does by itself (CMD-07). */
export const OWN_EVENTS: ReadonlySet<EventType> = new Set(EVENT_TYPES.filter((type) => !ACTS_OF_A_PERSON.has(type)));

export const ownWork: Rule = ({ type, data }) => {
  if (type === "plan.confirmed" && !data.auto) return "says that a person confirmed the plan";
  if (type === "input.received" && (data.origin === "user" || data.origin === "escalation_answer")) return "says that a person wrote it";
  return undefined;
};

/** For a start (CMD-09). */
export const RECOVERY_EVENTS: ReadonlySet<EventType> = new Set<EventType>([
  "ledger.lock_recovered", "ledger.recovered", "config.recorded", "policy.recorded", "model.responded", "tool.failed", "tool.denied", "exec.completed",
  "workspace.observed", "snapshot.extracted", "session.paused", "audit.completed", "check.recorded", "document.built", "bundle.exported",
]);

/** A recovery closes what a crash has left open. It knows no result, so it cannot record one. */
export const closing: Rule = ({ type, actor, data }) => {
  if (actor.kind !== "kernel") return "names another actor than the kernel";
  if (type === "check.recorded" && data.verdict !== "inconclusive") return "gives a verdict";
  if (type === "model.responded" && !(data.outcome === "error" && data.error === "aborted")) return "says more than that the call was broken off";
  return undefined;
};

/** The same transaction, with a rule for what is appended to it. Events of kernel commands do not pass here; for them the list of types has to do. */
export const under = (rule: Rule, tx: Transaction): Transaction => ({
  get head() { return tx.head; },
  get kernel() { return tx.kernel; },
  of: (projection) => tx.of(projection),
  append(...events) {
    for (const event of events) {
      const problem = rule(event);
      if (problem) throw new Error(`${event.type} ${problem} and may not be recorded here`);
    }
    tx.append(...events);
  },
});
