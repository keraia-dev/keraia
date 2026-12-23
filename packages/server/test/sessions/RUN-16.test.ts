// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import type { FauxTurn } from "@keraia/providers";
import { createAudit } from "../../src/audit/index.ts";
import { type Request, READY, always, calls, ended, handleIn, paraphrase, scene, test, text, wrote } from "./support.ts";

const CLAIMS = 12;
const verdict: FauxTurn = { steps: [{ text: JSON.stringify({ anchor: "", strength: "stronger", issue: "number", verdict: "not_supported" }) }] };

test("RUN-16 a stop ends the turn, and the checks of what was written go on", async () => {
  const body = (request: Request) => Array.from({ length: CLAIMS }, (_, n) => paraphrase(handleIn(request, "e")).replace("Dense", `In setting ${"abcdefghijkl"[n]}, dense`)).join("\n");
  const run = await scene({
    checker: true, audit: createAudit, checks: always(verdict, CLAIMS * 3),
    script: [...READY, calls(["search", { query: "dense" }]), (request) => calls(["read", { source: handleIn(request, "s") }]), (request) => calls(wrote(body(request))), { steps: [{ text: "I" }, "hang"] }, text("Done.")],
  });
  const session = await run.planned();
  // The first check is held, and with it at least its own end, until the stop has been recorded.
  const checking = run.models.hold("check");
  await run.say(session, "Go.");
  await checking.reached;
  await run.until(() => run.requests().length === 6);
  assert.equal((await run.abort(session)).changed, true);
  await run.rests(session, "paused", "user");
  const pause = run.of("session.paused").at(-1)!;
  checking.release();

  const verdicts = () => run.of("check.recorded").filter(({ data }) => data.code === "M-SUPPORT-CHECK");
  await run.until(() => verdicts().length === CLAIMS, "every check");
  assert.ok(verdicts().some(({ seq }) => seq > pause.seq), "a check ends after the stop");
  assert.equal(new Set(verdicts().map(({ data }) => ("claim" in data.target ? data.target.claim : ""))).size, CLAIMS);
  assert.ok(run.of("model.responded").every(({ data, actor }) => data.outcome === "ok" || (actor.kind !== "model" || actor.role === "generator")), "no call of the checker was cancelled");
  await run.quiet();
  assert.equal(run.requests().length, 6, "and no verdict starts a turn");
  await ended(run);
});
