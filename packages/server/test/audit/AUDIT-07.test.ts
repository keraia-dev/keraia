// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { FauxTurn } from "@keraia/providers";
import { type RunningChecker, createChecker } from "../../src/outside/checker.ts";
import type { CheckerPort } from "../../src/ports/index.ts";
import { ManualClock } from "../support/seams.ts";
import { CHECKER, NONE, type Say, honest, isTrue, newReview, serve, supported, verdictsOf, verifiers } from "./support.ts";

const FAILURES: readonly [string, (question: Parameters<Say>[0]) => FauxTurn][] = [
  ["provider_error", () => ({ steps: [{ fail: "invalid_request" }] })],
  ["provider_error", () => ({ steps: [{ fail: "server_error" }] })],
  ["provider_error", () => ({ steps: ["cut"] })],
  ["timeout", () => ({ steps: ["hang"] })],
  ["malformed_output", () => ({ steps: [{ text: "I think so." }] })],
  ["provider_refusal", () => ({ steps: [], stop: "refusal" })],
  ["model_mismatch", (question) => supported(question, { model: "judge-9" })],
  ["model_mismatch", (question) => supported(question, { model: null })],
];

for (const [reason, turn] of FAILURES) {
  test(`AUDIT-07 the next audit asks again exactly for a technical failure (${reason})`, async () => {
    const { root, claims } = newReview({ claims: 4 });
    let works = false;
    const server = await serve({ root }, { models: verifiers({ judge: (question) => (!works && question.statement === claims[1]!.statement && isTrue(question) ? turn(question) : honest(question)) }) });
    await server.submit();
    await server.pass(server.until("audit.completed"));
    assert.equal(verdictsOf(server.events("check.recorded")).find((text) => text.startsWith(claims[1]!.id)), `${claims[1]!.id} inconclusive ${reason}`);
    assert.deepEqual(claims.map((claim) => server.label(claim)), ["verified M", `unverified ${reason}`, "verified M", "verified M"]);
    const [before] = [server.models.asked("judge").length, works = true];
    const { changed, job } = await server.audit();
    assert.equal(changed, true);
    await server.until("audit.completed", 2);
    assert.deepEqual(server.events("audit.started")[1]!.data.claims, [{ claim: claims[1]!.id, version: 1 }]);
    assert.deepEqual(server.models.asked("judge").slice(before).filter(isTrue).map(({ statement }) => statement), [claims[1]!.statement]);
    assert.equal(server.label(claims[1]!), "verified M");
    assert.equal(server.events("audit.started")[1]!.id, job.job);

    // Now every verdict counts, and nothing is asked any more.
    const calls = server.models.asked("judge").length;
    const again = await server.audit();
    assert.deepEqual([again.changed, again.job.state, again.job.job], [false, "succeeded", job.job]);
    assert.equal(server.models.asked("judge").length, calls);
  });
}

test("AUDIT-07 the checker is asked again at the next submission, and only where it had failed", async () => {
  const { root, claims } = newReview({ claims: 3, checker: CHECKER, auditor: NONE });
  let works = false;
  const server = await serve({ root }, { models: verifiers({ check: (question) => (!works && question.statement === claims[2]!.statement ? { steps: [{ fail: "invalid_request" }] } : honest(question)) }) });
  await server.submit();
  await server.until("check.recorded", 3, ({ data }) => data.code === "M-SUPPORT-CHECK");
  const before = server.models.asked("check").length;
  works = true;
  await server.submit();
  const checks = await server.until("check.recorded", 4, ({ data }) => data.code === "M-SUPPORT-CHECK");
  assert.deepEqual(server.models.asked("check").slice(before).map(({ statement }) => statement), [claims[2]!.statement]);
  assert.deepEqual(verdictsOf(checks, "M-SUPPORT-CHECK").filter((text) => text.startsWith(claims[2]!.id)), [`${claims[2]!.id} inconclusive provider_error`, `${claims[2]!.id} pass`]);
});

const LOCAL = { method: "minicheck", model: "factcg-deberta-v3-large", revision: "r1", weights: `sha256:${"a".repeat(64)}` } as const;

test("AUDIT-07 a local checker that is not there gives no verdict, and its scores are read as the policy says", async () => {
  const { root, claims } = newReview({ claims: 4, checker: LOCAL, auditor: NONE });
  const scores = ["0.6500", "0.3500", "0.3501", "0.6499"];
  let works = false;
  const checker: CheckerPort = {
    identity: async () => ({ ok: true, binding: LOCAL }),
    async score([item]) { return works ? { ok: true, scores: [scores[claims.findIndex(({ statement }) => statement === item!.claim)]!] } : { ok: false, reason: "crashed", detail: "" }; },
  };
  const server = await serve({ root }, { checker });
  await server.submit();
  await server.until("check.recorded", 4, ({ data }) => data.code === "M-SUPPORT-CHECK");
  assert.deepEqual(verdictsOf(server.events("check.recorded"), "M-SUPPORT-CHECK"), claims.map(({ id }) => `${id} inconclusive worker_unavailable`));
  works = true;
  await server.submit();
  await server.until("check.recorded", 8, ({ data }) => data.code === "M-SUPPORT-CHECK");
  assert.deepEqual(verdictsOf(server.events("check.recorded"), "M-SUPPORT-CHECK").slice(4), [`${claims[0]!.id} pass`, `${claims[1]!.id} fail below_threshold`, `${claims[2]!.id} inconclusive between_thresholds`, `${claims[3]!.id} inconclusive between_thresholds`]);
});

test("AUDIT-07 a local checker with other weights than the session names is another checker", async () => {
  const { root, claims } = newReview({ claims: 1, checker: LOCAL, auditor: NONE });
  const checker: CheckerPort = { identity: async () => ({ ok: true, binding: { ...LOCAL, revision: "r2" } }), score: async () => ({ ok: true, scores: ["1.0000"] }) };
  const server = await serve({ root }, { checker });
  await server.submit();
  await server.until("check.recorded", 1, ({ data }) => data.code === "M-SUPPORT-CHECK");
  assert.deepEqual(verdictsOf(server.events("check.recorded"), "M-SUPPORT-CHECK"), [`${claims[0]!.id} inconclusive model_mismatch`]);
});

test("AUDIT-07 the local model is started once, looked for again after a while if it was not there, and stopped with the server", async () => {
  const clock = new ManualClock();
  const hooks: (() => Promise<void> | void)[] = [];
  let [there, starts, closed] = [false, 0, 0];
  const running: RunningChecker = { identity: async () => ({ ok: true, binding: LOCAL }), score: async () => ({ ok: true, scores: ["0.9000"] }), close: async () => { closed += 1; } };
  const checker = createChecker({ site: { root: "/nowhere" } as never, clock, log: { write() {} }, life: { onLeaving: (_: string, end: () => Promise<void> | void) => { hooks.push(end); } } as never }, async () => {
    starts += 1;
    if (!there) throw new Error("no such file");
    return running;
  });
  const missing = await checker.score([{ id: "1", claim: "a", document: "b" }], 1_000);
  assert.equal(!missing.ok && missing.reason, "worker_unavailable");
  assert.equal((await checker.identity()).ok, false);
  assert.equal(starts, 1);
  there = true;
  clock.advance(60_000);
  const both = await Promise.all([checker.identity(), checker.score([], 1_000)]);
  assert.deepEqual(both.map(({ ok }) => ok), [true, true]);
  assert.equal(starts, 2);
  for (const end of hooks) await end();
  assert.equal(closed, 1);
  assert.equal((await checker.identity()).ok, false, "nothing is started again after the end");
});
