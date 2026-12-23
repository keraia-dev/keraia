// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { AUDITOR, NONE, OTHER, type Say, honest, isTrue, newReview, rejected, serve, statementFor, verdictsOf, verifiers } from "./support.ts";

/** Changes its mind: rejects a claim the first time and passes it afterwards. */
function wavering(): Say {
  const seen = new Set<string>();
  return (question) => {
    if (!isTrue(question) || seen.has(question.statement)) return honest(question);
    seen.add(question.statement);
    return rejected();
  };
}

type Start = "submit" | "manual";
for (const first of ["submit", "manual"] as const) {
  for (const second of ["submit", "manual"] as const) {
    for (const when of ["while it runs", "after its end"] as const) {
      test(`AUDIT-13 ${second} ${when}, after ${first}: one call for each version, and the first verdict stays`, async () => {
        const { root, claims } = newReview({ claims: 3, submitted: first === "manual" });
        const [reached, gate] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
        if (when === "after its end") gate.resolve();
        const server = await serve({ root }, { models: verifiers({ judge: wavering(), gate: () => { reached.resolve(); return gate.promise; } }) });
        const start = async (how: Start) => { if (how === "submit") await server.submit(); else await server.audit(); };
        await start(first);
        if (when === "after its end") await server.until("audit.completed");
        else await reached.promise;
        await start(second);
        gate.resolve();
        await server.until("audit.completed");
        // Two starts at once are one audit, and a manual one says so.
        const [one, two] = [await server.audit(), await server.audit()];
        assert.deepEqual([one.changed, two.changed, one.job.job === two.job.job], [false, false, true]);

        const asked = server.models.asked("judge").filter(isTrue).map(({ statement }) => statement);
        assert.deepEqual(asked.toSorted(), claims.map(({ statement }) => statement).toSorted());
        assert.deepEqual(verdictsOf(server.events("check.recorded")).toSorted(), claims.map(({ id }) => `${id} fail not_supported`).toSorted());
        assert.ok(claims.every((claim) => server.label(claim) === "rejected M not_supported"));
      });
    }
  }
}

test("AUDIT-13 the same statement on the same passage is one question, wherever it stands in the document", async () => {
  for (const judge of [honest, (question) => (isTrue(question) ? rejected() : honest(question))] satisfies Say[]) {
    const { root, claims } = newReview({ claims: 4, lines: ([one, two]) => [0, 1, 0, 1].map((n) => `${statementFor(n)} [[${[one, two][n]!}]].`) });
    const server = await serve({ root }, { models: verifiers({ judge }) });
    await server.submit();
    await server.until("audit.completed");
    assert.equal(server.events("audit.started")[0]!.data.claims.length, 2);
    // Altered copies are drawn from the statements as well, and none of them may come up twice.
    const probes = server.events("probe.recorded").filter(({ data }) => data.kind !== "opposite").map(({ data: { statement, fragments } }) => JSON.stringify([statement, fragments]));
    assert.equal(new Set(probes).size, probes.length);
    assert.equal(server.models.asked("judge").filter(isTrue).length, 2);
    const labels = claims.map((claim) => server.label(claim));
    assert.deepEqual(new Set(labels), new Set([judge === honest ? "verified M" : "rejected M not_supported"]), "one answer counts for both");
    // Nothing is left to ask.
    const calls = server.models.asked("judge").length;
    await server.submit();
    assert.equal(server.models.asked("judge").length, calls);
    await server.stop();
  }
});

test("AUDIT-13 a person who asks while an audit runs gets the job of that audit", async () => {
  const { root } = newReview({ claims: 2 });
  const [reached, gate] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const server = await serve({ root }, { models: verifiers({ gate: () => { reached.resolve(); return gate.promise; } }) });
  await server.submit();
  await reached.promise;
  const { changed, job } = await server.audit();
  assert.deepEqual([changed, job.job, job.state], [false, server.events("audit.started")[0]!.id, "running"]);
  gate.resolve();
  await server.until("audit.completed");
  assert.equal(server.events("audit.started").length, 1);
});

test("AUDIT-13 back at the first auditor, its verdicts count again without a call, and those of the second one stay in the ledger", async () => {
  const { root, claims } = newReview({ claims: 3 });
  const server = await serve({ root }, { models: verifiers({ other: (question) => (question.statement === claims[0]!.statement ? rejected() : honest(question)) }) });
  await server.submit();
  await server.until("audit.completed");
  const calls = server.models.asked("judge").length;

  await server.begin({ auditor: OTHER });
  assert.ok(claims.every((claim) => server.label(claim) === "pending M-SUPPORT-AUDIT"));
  await server.audit();
  await server.until("audit.completed", 2);
  assert.deepEqual(claims.map((claim) => server.label(claim)), ["rejected M not_supported", "verified M", "verified M"]);

  await server.begin({ auditor: AUDITOR });
  assert.ok(claims.every((claim) => server.label(claim) === "verified M"));
  assert.equal((await server.audit()).changed, false);
  assert.equal(server.models.asked("judge").length, calls);
  // Whoever looks at the first claim finds both verdicts, each with the name of who gave it.
  const both = server.view((view) => view.checksOf(view.claims.get(claims[0]!.id)!.current, "M-SUPPORT-AUDIT").map(({ actor, data }) => [actor.kind === "model" && actor.model, data.verdict]));
  assert.deepEqual(both, [["judge-1", "pass"], ["judge-2", "fail"]]);
});

test("AUDIT-13 without an auditor, or before anything was handed in, a person is told so and nothing is recorded", async () => {
  const none = await serve(newReview({ auditor: NONE, submitted: true }));
  const before = none.events("audit.started").length;
  const refused = await none.client.call("startAudit", { params: { document: "review" }, body: {} } as never);
  refused.refused("not_configured");
  assert.equal(none.events("audit.started").length, before);
  const draft = await serve(newReview());
  (await draft.client.call("startAudit", { params: { document: "review" }, body: {} } as never)).refused("nothing_submitted");
  (await draft.client.call("startAudit", { params: { document: "another" }, body: {} } as never)).refused("not_found");
});
