// SPDX-License-Identifier: AGPL-3.0-only

import { type SessionsState, sessionsState, standingOf } from "@keraia/host";
import type { History } from "../../src/ports/index.ts";
import type { TestClient } from "../support/client.ts";

export const WORDS = ["Write about retrieval.", "Keep it short."] as const;

/**
 * Does what a person has to do now, looking only at what is there, until the document is handed over and nothing runs any
 * more. So it goes on after a crash from wherever the ledger stands.
 */
export async function actAsPerson({ client, history }: { client: TestClient; history: History }): Promise<void> {
  for (let left = 20_000; left > 0; left -= 1) {
    const now = history.read((state) => {
      const sessions = state.of(sessionsState) as SessionsState;
      const session = [...sessions.sessions.values()].at(-1);
      return session && { id: session.id, plan: [...sessions.plans.values()].at(-1), standing: standingOf(session, -1), isPlanned: [...sessions.plans.values()].some(({ confirmations }) => confirmations.length > 0) };
    });
    const events = history.after(-1, Number.POSITIVE_INFINITY);
    const said = events.filter((event) => event.type === "input.received" && event.data.origin === "user").length;
    if (!now) (await client.call("createSession", { body: { document: "review" } })).ok();
    else {
      const params = { session: now.id };
      const { state } = now.standing;
      const reason = now.standing.state === "paused" ? now.standing.reason : undefined;
      if (said === 0) (await client.call("sendInput", { params, body: { text: WORDS[0], mode: "queue" } })).ok();
      else if (reason === "plan_confirmation") (await client.call("confirmPlan", { params: { plan: now.plan!.id }, body: {} })).ok();
      else if (now.isPlanned && said === 1) (await client.call("sendInput", { params, body: { text: WORDS[1], mode: "steer" } })).ok();
      else if (reason === "restart") (await client.call("resumeSession", { params })).ok();
      else if (state === "idle" && events.some(({ type }) => type === "document.submitted")) return;
      else if (state === "running") await new Promise((resolve) => { setTimeout(resolve, 1); });
      else throw new Error(`nobody knows what to do about a session that is ${state} ${reason ?? ""}`);
    }
  }
  throw new Error("the work does not come to an end");
}
