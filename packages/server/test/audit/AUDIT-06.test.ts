// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { FauxTurn } from "@keraia/providers";
import { ANSWER_MS } from "../../../host/src/verify/ask.ts";
import { CHECKER, NONE, type Say, answer, honest, newReview, serve, supported, verdictsOf, verifiers } from "./support.ts";

const good = { anchor: "In the setting numbered S0 the retriever R0", strength: "same", issue: "none", verdict: "supported" };
const text = JSON.stringify(good);
const says = (said: string, turn: Partial<FauxTurn> = {}): FauxTurn => ({ steps: [{ text: said }], ...turn });

/** What the model says about the one claim, and the reason the ledger then has. */
const FORMS: readonly [name: string, turn: FauxTurn, reason: string, calls: number][] = [
  ["two verdicts, the good one last", says(text.replace("{", '{"verdict":"not_supported",')), "malformed_output", 3],
  ["two verdicts, one of them written with an escape", says(text.replace("{", '{"\\u0076erdict":"not_supported",')), "malformed_output", 3],
  ["supported, but the number is wrong", answer({ ...good, issue: "number" }), "cannot_determine", 1],
  ["supported, but stronger than the source", answer({ ...good, strength: "stronger" }), "cannot_determine", 1],
  ["supported by a passage about something else", answer({ ...good, strength: "unrelated" }), "cannot_determine", 1],
  ["two objects", says(`${text}\n${text}`), "malformed_output", 3],
  ["prose around the object", says(`Here is my verdict:\n${text}`), "malformed_output", 3],
  ["prose around a fence with the object", says(`Yes.\n\`\`\`json\n${text}\n\`\`\``), "malformed_output", 3],
  ["one key too many", answer({ ...good, confidence: "high" }), "malformed_output", 3],
  ["one key too few", answer({ strength: "same", issue: "none", verdict: "supported" }), "malformed_output", 3],
  ["another word for yes", answer({ ...good, verdict: "yes" }), "malformed_output", 3],
  ["a cut answer that is an object all the same", says(text, { stop: "length" }), "malformed_output", 3],
  ["a refusal", says(text, { stop: "refusal" }), "provider_refusal", 1],
  ["words that are not in the passage", answer({ ...good, anchor: "the retriever R0 improves recall for all tasks and readers" }), "anchor_not_found", 1],
  ["words of the claim and not of the passage", answer({ ...good, anchor: "The retriever R0 improves recall by twenty percent over it" }), "anchor_not_found", 1],
  ["no words", answer({ ...good, anchor: "" }), "anchor_too_short", 1],
];

for (const role of ["auditor", "checker"] as const) {
  const name = role === "auditor" ? "judge" : "check";
  const code = role === "auditor" ? "M-SUPPORT-AUDIT" : "M-SUPPORT-CHECK";
  /** One claim, and nothing else to ask but its opposite. */
  const review = () => newReview({ claims: 1, policy: { probes: { min: 0, fraction: "0" } }, ...(role === "auditor" ? {} : { checker: CHECKER, auditor: NONE }) });
  const asks = async (say: Say, options: Parameters<typeof verifiers>[0] = {}) => {
    const { root, claims } = review();
    const server = await serve({ root }, { models: verifiers({ ...options, [name]: say }) });
    // The other questions of an audit are about changed statements.
    const about = () => server.models.asked(name).filter(({ statement, passages }) => statement === claims[0]!.statement && passages[0]!.includes("R0"));
    await server.submit();
    return { server, claim: claims[0]!, about };
  };

  for (const [form, turn, reason, calls] of FORMS) {
    test(`AUDIT-06 ${role}: ${form} is no verdict (${reason})`, async () => {
      const { server, claim, about } = await asks((question) => (question.statement === "The retriever R0 improves recall by 20% over the baseline." && question.passages[0]!.includes("R0") ? turn : honest(question)));
      await server.pass(server.until("check.recorded", 1, ({ data }) => data.code === code));
      assert.deepEqual(verdictsOf(server.events("check.recorded"), code), [`${claim.id} inconclusive ${reason}`]);
      assert.equal(about().length, calls);
      assert.ok(!server.label(claim).startsWith("verified"), server.label(claim));
      await server.stop();
    });
  }

  test(`AUDIT-06 ${role}: an answer after the deadline is recorded as bytes and changes nothing`, async () => {
    const gate = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const { server, claim } = await asks((question) => supported(question), { gate: (model) => { if (model === name) { reached.resolve(); return gate.promise; } return undefined; } });
    await reached.promise;
    // Silence of the provider is a matter of MODEL; the time runs out in the moment in which the answer comes.
    server.seams.clock.advance(ANSWER_MS);
    gate.resolve();
    await server.pass(server.until("check.recorded", 1, ({ data }) => data.code === code));
    assert.deepEqual(verdictsOf(server.events("check.recorded"), code), [`${claim.id} inconclusive timeout`]);
    assert.ok(!server.label(claim).startsWith("verified"));
    await server.stop();
  });

  test(`AUDIT-06 ${role}: a whole answer whose last byte comes too late is kept as it came, and is no verdict`, async () => {
    const { root, claims: [claim] } = review();
    const server: Awaited<ReturnType<typeof serve>> = await serve({ root }, { storing(content) { if (content.includes("supported") && !content.includes("You check whether")) server.seams.clock.advance(ANSWER_MS); } });
    await server.submit();
    await server.pass(server.until("check.recorded", 1, ({ data }) => data.code === code));
    assert.deepEqual(verdictsOf(server.events("check.recorded"), code), [`${claim!.id} inconclusive timeout`]);
    const { call } = server.events("check.recorded").find(({ data }) => data.code === code)!.data.method!;
    const responded = server.events("model.responded").find(({ data }) => data.call === call)!.data;
    assert.equal(responded.outcome, "ok");
    assert.match(new TextDecoder().decode(await server.core.blobs.read(responded.raw!)), /supported/);
    await server.stop();
  });
}

test("AUDIT-06 a clean answer passes, so the rows above fail for their own reasons", async () => {
  const { root, claims } = newReview({ claims: 1, checker: CHECKER });
  const server = await serve({ root }, { models: verifiers({ check: () => answer(good) }) });
  await server.submit();
  await server.until("audit.completed");
  await server.until("check.recorded", 1, ({ data }) => data.code === "M-SUPPORT-CHECK");
  assert.equal(server.label(claims[0]!), "verified M");
  assert.deepEqual(verdictsOf(server.events("check.recorded"), "M-SUPPORT-CHECK"), [`${claims[0]!.id} pass`]);
});
