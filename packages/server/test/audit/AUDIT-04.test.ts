// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { AUDITOR, type Say, honest, isTrue, newReview, rejected, serve, supported, verdictsOf, verifiers } from "./support.ts";

// The checker is asked while the agent writes, so its question comes first. Both have one model and one prompt.
for (const [first, second, checker, label] of [
  [supported, () => rejected(), "pass", "rejected M not_supported"],
  [() => rejected(), supported, "fail not_supported", "verified M"],
] as const) {
  test(`AUDIT-04 one model is checker and auditor: the checker says ${checker}, and the claim is ${label}`, async () => {
    const { root, claims: [claim], session } = newReview({ claims: 1, checker: AUDITOR });
    const judge: Say = (question) => (isTrue(question) ? (question.before === 0 ? first(question) : second(question)) : honest(question));
    const server = await serve({ root }, { models: verifiers({ judge }) });
    await server.record({ type: "session.resumed", actor: { kind: "kernel", version: "1" }, session, data: { cause: "restart" } });
    await server.until("check.recorded", 1, ({ data }) => data.code === "M-SUPPORT-CHECK");
    // An answer of the checker is no audit.
    assert.equal(server.label(claim!), "pending M-SUPPORT-AUDIT");
    await server.submit();
    await server.until("audit.completed");

    assert.deepEqual(verdictsOf(server.events("check.recorded"), "M-SUPPORT-CHECK"), [`${claim!.id} ${checker}`]);
    assert.equal(server.label(claim!), label);
    const texts = server.models.asked("judge").filter(isTrue).map(({ whole }) => whole.replaceAll(/ [0-9a-f]{16}>/g, ">"));
    assert.equal(texts.length, 2);
    assert.equal(texts[0], texts[1], "the two questions are the same bytes apart from their markers");
    // Each verdict names a call of its own role.
    const asked = new Map(server.events("model.requested").map(({ data }) => [data.call, data.role]));
    const support = server.events("check.recorded").filter(({ data }) => data.code.startsWith("M-"));
    assert.deepEqual(support.map(({ actor, data }) => [data.code, asked.get(data.method!.call!), actor.kind === "model" && actor.role]), [["M-SUPPORT-CHECK", "checker", "checker"], ["M-SUPPORT-AUDIT", "auditor", "auditor"]]);
    assert.notEqual(support[0]!.data.method!.call, support[1]!.data.method!.call);
  });
}
