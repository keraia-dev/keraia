// SPDX-License-Identifier: AGPL-3.0-only

import type { Ok, PauseReason, SessionActivity, Ulid } from "../contract/index.ts";
import type { View } from "./copies.ts";

type Awaiting = NonNullable<Ok<"getSession">["awaiting"]>;
/** What a session waits for a person to say. */
export type Question = Awaiting & { readonly session: Ulid };

/** Pauses with a question behind them. */
const ASKING: ReadonlySet<PauseReason | undefined> = new Set<PauseReason | undefined>(["plan_confirmation", "escalation", "query_confirmation"]);

export interface QuestionsDeps {
  readonly view: (session: Ulid) => View<"getSession">;
  readonly sessions: ReadonlyMap<Ulid, SessionActivity>;
  readonly asked: (question: Question) => void;
  /** Somebody has answered, here or in another window, or the question is void. */
  readonly closed: (question: Question) => void;
}

/**
 * What a person is asked. It follows from the present state of a session and never from an event, which may be a year old
 * and answered long ago (CLIENT-04). While this client is not live every copy is out of date, so nobody is asked then.
 */
export class Questions {
  readonly #deps: QuestionsDeps;
  readonly #views = new Map<Ulid, View<"getSession">>();
  readonly open = new Map<Ulid, Question>();

  constructor(deps: QuestionsDeps) {
    this.#deps = deps;
  }

  look(): void {
    const { sessions, view } = this.#deps;
    for (const { session, pausedFor } of sessions.values()) if (ASKING.has(pausedFor) && !this.#views.has(session)) this.#views.set(session, view(session));
    for (const [session, copy] of [...this.#views]) {
      if (copy.isOutdated) continue;
      const awaiting = copy.body?.awaiting ?? undefined;
      this.#settle(session, awaiting);
      if (awaiting || ASKING.has(sessions.get(session)?.pausedFor)) continue;
      copy.close();
      this.#views.delete(session);
    }
  }

  /** The ledger was replaced. */
  forget(): void {
    for (const copy of this.#views.values()) copy.close();
    this.#views.clear();
    for (const session of [...this.open.keys()]) this.#settle(session, undefined);
  }

  #settle(session: Ulid, awaiting: Awaiting | undefined): void {
    const known = this.open.get(session);
    if (known && awaiting && idOf(known) === idOf(awaiting)) return;
    if (known) {
      this.open.delete(session);
      this.#deps.closed(known);
    }
    if (!awaiting) return;
    const question = { ...awaiting, session };
    this.open.set(session, question);
    this.#deps.asked(question);
  }
}

const idOf = (awaiting: Awaiting): Ulid => (awaiting.kind === "plan" ? awaiting.plan : awaiting.kind === "escalation" ? awaiting.escalation.escalation : awaiting.invocation);
