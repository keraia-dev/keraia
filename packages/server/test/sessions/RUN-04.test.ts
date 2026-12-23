// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import type { FauxTurn } from "@keraia/providers";
import { type Scene, type SceneOptions, READY, always, calls, ended, planned, said, scene, text, test } from "./support.ts";

interface Pause {
  reason: string;
  /** The answers that end in this pause, after a plan is confirmed. */
  turns: FauxTurn[];
  options?: SceneOptions;
  /** What the test itself does while the last answer is held. */
  stop?: true;
  /** Whether going on without a word makes sense, and what holds a message back. */
  resumes: boolean;
  blockedBy?: "escalation" | "query";
}
const PAUSES: Pause[] = [
  { reason: "refusal", turns: [{ steps: [{ text: "No." }], stop: "refusal" }], resumes: false },
  { reason: "provider_error", turns: [{ steps: [{ fail: "auth" }] }], resumes: true },
  { reason: "output_truncated", turns: Array.from({ length: 3 }, () => ({ steps: [{ text: "and" }], stop: "length" as const })), resumes: true },
  { reason: "step_limit", turns: [calls(["find", { query: "1" }]), calls(["find", { query: "2" }]), calls(["find", { query: "3" }])], options: { limits: { sessionSteps: 3 } }, resumes: true },
  { reason: "user", turns: [{ steps: ["hang"] }], stop: true, resumes: true },
  { reason: "plan_confirmation", turns: [calls(planned("another?"))], resumes: false },
  { reason: "escalation", turns: [calls(["escalate", { kind: "question", message: "Which?" }])], resumes: false, blockedBy: "escalation" },
  { reason: "query_confirmation", turns: [calls(["web_search", { query: "secret" }])], options: { settings: (config) => ({ ...config, web: { ...config.web, search: "brave", confirm_queries: true } }) }, resumes: false, blockedBy: "query" },
];

async function pausedBy({ reason, turns, options = {}, stop }: Pause): Promise<{ run: Scene; session: string }> {
  const run = await scene({ ...options, script: [...READY, ...turns, ...always(text("on it"), 5)] });
  const session = await run.planned();
  await run.say(session, "Go.");
  if (stop) {
    await run.until(() => run.of("model.requested").length === 3);
    await run.abort(session);
  }
  await run.rests(session, "paused", reason);
  return { run, session };
}

for (const pause of PAUSES) {
  const { reason, blockedBy, resumes, options = {} } = pause;
  for (const when of ["live", "after a restart"] as const) {
    test(`RUN-04 a session paused for ${reason} can be moved, ${when}`, async () => {
      for (const how of ["queue", "steer", "resume"] as const) {
        const begun = await pausedBy(pause);
        const { session } = begun;
        let { run } = begun;
        if (when === "after a restart") {
          const root = run.crash();
          await ended(run).catch((error: unknown) => { if (blockedBy !== "query") throw error; });
          run = await scene({ ...options, root, script: always(text("on it"), 5) });
        }
        // A query that nobody can confirm any more is closed, and the session only waits for a word (RUN-06).
        const isAsking = !(blockedBy === "query" && when !== "live");
        await run.rests(session, "paused", isAsking ? reason : "restart");
        const from = run.requests().length;
        if (how === "resume") {
          const answer = await run.client.call("resumeSession", { params: { session } });
          if (resumes || !isAsking) answer.ok();
          else assert.equal(answer.refused("session_busy").details?.session, session);
        } else {
          const { blockedBy: said } = await run.say(session, "Go on, please.", how);
          assert.equal(said, isAsking && blockedBy !== undefined ? blockedBy : null);
        }
        await run.quiet();
        const goesOn = how === "resume" ? resumes || !isAsking : blockedBy === undefined || !isAsking;
        if (goesOn) {
          await run.rests(session, "idle");
          assert.ok(run.requests().length > from, `${how}: another request`);
          if (how !== "resume") assert.ok(said(run.requests().at(-1)!).includes("Go on, please."));
          assert.equal(run.of("session.resumed").at(-1)!.data.cause, how === "resume" ? (isAsking ? "user" : "restart") : "input");
          await ended(run);
        } else {
          await run.rests(session, "paused", reason);
          assert.equal(run.requests().length, from, `${how}: the question stays open`);
          if (how !== "resume") assert.equal(run.record(session).waiting.at(-1)!.mode, how, "and the message waits");
        }
      }
    });
  }
}

test("RUN-04 after a refusal the next request begins anew, without what was refused", async () => {
  const run = await scene({ script: [...READY, calls(["find", { query: "x" }]), { steps: [{ text: "I will not." }], stop: "refusal" }, text("on it")] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.rests(session, "paused", "refusal");
  await run.say(session, "Leave that part out.");
  await run.rests(session, "idle");
  assert.equal(run.of("context.epoch_started").at(-1)!.data.reason, "refusal");
  const last = run.requests().at(-1)!;
  assert.ok(!last.messages.some(({ role }) => role === "assistant"), "the vendor refuses the same history again");
  assert.ok(said(last).includes("Leave that part out."));
  await ended(run);
});
