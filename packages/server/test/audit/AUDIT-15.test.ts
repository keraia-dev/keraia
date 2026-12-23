// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { AUDITS_PER_GATE, VERIFIER_PROMPT } from "@keraia/host";
import { Audits } from "../../../host/src/verify/audits.ts";
import type { JobContext } from "../../src/ports/index.ts";
import { type AuditServer, OTHER, type Say, honest, isTrue, newReview, rejected, serve, supported, verdictsOf, verifiers } from "./support.ts";

const OLD = "judge-1-20261001";
const NEW = "judge-1-20261201";
/** Answers as this model. */
const as = (model: string): Say => (question) => (isTrue(question) ? supported(question, { model }) : rejected({ model }));

/** The gate of a release, as far as audits are concerned. RELEASE brings the rest. */
async function gate(server: AuditServer): Promise<void> {
  const audits = new Audits({ ...server.core, config: server.core.site.config });
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  server.core.jobs.start({ kind: "release_gate", equal: "review", document: "review", run: (job: JobContext) => audits.settle(job, "review").then(resolve, (error: unknown) => { reject(error as Error); throw error; }) });
  await promise;
}
const byModel = (server: AuditServer) => server.events("check.recorded").filter(({ data }) => data.code === "M-SUPPORT-AUDIT").map(({ actor, data }) => `${actor.kind === "model" ? actor.model : ""} ${data.verdict}${"reason" in data ? ` ${data.reason}` : ""}`);

test("AUDIT-15 another model answers behind the same name in the middle of an audit", async () => {
  // Sentences without a word that has an opposite, and no probes: there is one question for each claim.
  const lines = (evidence: readonly string[]) => evidence.slice(0, 8).map((handle, n) => `On the test set of that year R${n} has a gain of ${n + 20}% [[${handle}]].`);
  const { root, claims } = newReview({ claims: 8, lines, policy: { probes: { min: 0, fraction: "0" } } });
  const server = await serve({ root }, { models: verifiers({ judge: (question) => supported(question, { model: question.before < 3 ? OLD : NEW }) }) });
  await server.submit();
  await server.until("audit.completed");
  const labels = claims.map((claim) => server.label(claim));
  const passed = byModel(server).filter((text) => text === `${OLD} pass`).length;
  assert.ok(passed >= 1 && passed <= 3);
  assert.deepEqual(new Set(byModel(server)), new Set([`${OLD} pass`, `${OLD} inconclusive model_mismatch`]));
  assert.equal(labels.filter((label) => label === "verified M").length, passed);
  assert.equal(labels.filter((label) => label === "unverified model_mismatch").length, 8 - passed);

  // The new model takes the office with its first verdict, and the old ones stop counting. So the gate needs two audits.
  await gate(server);
  assert.equal(server.events("audit.started").length, 1 + AUDITS_PER_GATE);
  assert.ok(claims.every((claim) => server.label(claim) === "verified M"));
  const counting = server.view((view) => claims.map(({ id }) => view.checksOf(view.claims.get(id)!.current, "M-SUPPORT-AUDIT").at(-1)!.actor));
  assert.ok(counting.every((actor) => actor.kind === "model" && actor.model === NEW), "nothing is verified on the word of the one that is gone");
  const calls = server.models.asked("judge").length;
  await gate(server);
  assert.equal(server.models.asked("judge").length, calls);
});

test("AUDIT-15 the first model comes back behind the name: its first verdicts count again, and no audit is in vain", async () => {
  const line = (handle: string, n: number) => `On the test set of that year R${n} has a gain of ${n + 20}% [[${handle}]].`;
  const { root, claims, evidence } = newReview({ claims: 3, lines: (handles) => handles.slice(0, 3).map(line), policy: { probes: { min: 0, fraction: "0" } } });
  let [model, isStrict] = [OLD, true];
  const server = await serve({ root }, { models: verifiers({ judge: (question) => (isStrict && question.statement.includes("R0 ") ? rejected({ model }) : supported(question, { model })) }) });
  const labels = () => claims.map((claim) => server.label(claim).split(" ").slice(0, 2).join(" "));
  await server.submit();
  await server.until("audit.completed");
  assert.deepEqual(labels(), ["rejected M", "verified M", "verified M"]);
  // A new claim is judged by another model behind the same name, which so takes the office.
  model = NEW;
  await server.write([`On the test set of that year R0 has a gain of 20% on 500 questions [[${evidence[0]!}]].`]);
  await server.submit();
  await server.until("audit.completed", 2);
  assert.ok(labels().every((label) => !label.startsWith("verified")));
  // And back. The first model is milder now, and that helps nobody.
  [model, isStrict] = [OLD, false];
  await server.audit();
  await server.until("audit.completed", 3);
  assert.deepEqual(server.events("audit.completed").map(({ data }) => data.outcome), ["completed", "completed", "completed"]);
  assert.deepEqual(labels(), ["rejected M", "verified M", "verified M"]);
});

test("AUDIT-15 a name that means another model with every answer ends the gate after a bounded number of audits", async () => {
  const { root, claims } = newReview({ claims: 6, submitted: true });
  const server = await serve({ root }, { models: verifiers({ judge: (question) => as(question.before % 2 === 0 ? OLD : NEW)(question) }) });
  await gate(server);
  assert.equal(server.events("audit.started").length, AUDITS_PER_GATE);
  // No claim is verified by a model that is not in office, so no document has verdicts of two auditors at once.
  const verified = server.view((view) => claims.filter((claim) => server.label(claim) === "verified M").map(({ id }) => view.checksOf(view.claims.get(id)!.current, "M-SUPPORT-AUDIT").findLast(({ data }) => data.verdict === "pass")!.actor));
  assert.ok(new Set(verified.map((actor) => (actor.kind === "model" ? actor.model : ""))).size <= 1);
  assert.ok(claims.some((claim) => server.label(claim) !== "verified M"));
});

for (const [change, roles] of [["another auditor in the settings", { auditor: OTHER }], ["another prompt after an upgrade", { prompt: `${VERIFIER_PROMPT}\nThink twice.` }]] as const) {
  test(`AUDIT-15 ${change}: no claim stays verified, and the gate asks for all of them again`, async () => {
    const { root, claims } = newReview({ claims: 4 });
    const server = await serve({ root });
    await server.submit();
    await server.until("audit.completed");
    assert.ok(claims.every((claim) => server.label(claim) === "verified M"));
    await server.begin(roles);
    assert.ok(claims.every((claim) => server.label(claim) === "pending M-SUPPORT-AUDIT"));
    await gate(server);
    assert.equal(server.events("audit.started").length, 2);
    assert.deepEqual([server.events("audit.started")[1]!.data.trigger, server.events("audit.started")[1]!.data.claims.length], ["release_gate", 4]);
    assert.ok(claims.every((claim) => server.label(claim) === "verified M"));
    assert.equal(verdictsOf(server.events("check.recorded")).length, 8);
    const asked = server.models.requests("auditor" in roles ? "other" : "judge").at(-1)!;
    assert.equal(JSON.stringify(asked).includes("Think twice."), !("auditor" in roles), "the prompt is the one of the session");
  });
}

test("AUDIT-15 a session whose auditor the running server does not have gets no verdict from another one", async () => {
  const { root, claims } = newReview({ claims: 2, auditor: { ...OTHER, model: "gone" } });
  const server = await serve({ root }, { models: verifiers({ judge: honest, other: honest }) });
  await server.submit();
  (await server.client.call("startAudit", { params: { document: "review" }, body: {} } as never)).refused("not_configured");
  assert.equal(server.models.asked("judge").length + server.models.asked("other").length, 0);
  assert.ok(claims.every((claim) => server.label(claim) === "pending M-SUPPORT-AUDIT"));
});
