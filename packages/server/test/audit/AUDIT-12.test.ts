// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { type AuditServer, LONG, copyWhen, isMoved, isTrue, newReview, serve, verdictsOf, verifiers } from "./support.ts";

const measured = (server: AuditServer) => server.events("probe.recorded").filter(({ data }) => data.kind !== "opposite").length;

test("AUDIT-12 a crash after any of the results leaves no claim pending and asks for no verdict twice", LONG, async () => {
  const { root, claims } = newReview({ claims: 6 });
  const first = await serve({ root });
  const copies = copyWhen(first, (events) => events.some(({ type }) => type === "check.recorded" || type === "probe.recorded"));
  await first.submit();
  await first.until("audit.completed");
  const undisturbed = first.labels();
  const planned = claims.length + first.events("audit.started")[0]!.data.probes;
  assert.equal(copies.length, planned);

  for (const [n, copy] of copies.entries()) {
    const server = await serve({ root: copy });
    const verdicts = verdictsOf(server.events("check.recorded")).length;
    assert.equal(verdicts + measured(server), n + 1);
    // The server that died could not say how the audit ended. The next one can, from what is there.
    assert.equal(server.events("audit.completed")[0]!.data.outcome, n + 1 === planned ? "completed" : "aborted");
    const { changed } = await server.audit();
    assert.equal(changed, n + 1 < planned);
    if (changed) await server.until("audit.completed", 2);
    assert.deepEqual(server.labels(), undisturbed, `after ${n + 1} results`);
    assert.equal(server.models.asked("judge").filter(isTrue).length, claims.length - verdicts);
    await server.stop();
  }
});

test("AUDIT-12 an audit with nothing but probes left to ask settles the passes of the one that died", async () => {
  const { root, claims } = newReview({ claims: 4 });
  const [all, held] = [Promise.withResolvers<void>(), new Set<string>()];
  const first = await serve({ root }, { models: verifiers({ gate: (_, question) => (isMoved(question) && held.size < 1 ? (held.add(question.statement), all.promise) : undefined) }) });
  void first.until("check.recorded", claims.length, ({ data }) => data.code === "M-SUPPORT-AUDIT").then(() => all.resolve());
  let verdicts = 0;
  const copies = copyWhen(first, (events) => events.some((event) => event.type === "check.recorded" && ++verdicts === claims.length));
  await first.submit();
  await first.until("audit.completed");
  const second = await serve({ root: copies[0]! });
  assert.equal(second.events("audit.completed")[0]!.data.outcome, "aborted");
  assert.ok(claims.every((claim) => second.label(claim) === "pending M-SUPPORT-AUDIT"));
  await second.audit();
  await second.until("audit.completed", 2);
  const started = second.events("audit.started")[1]!.data;
  assert.deepEqual(started.claims, []);
  assert.ok(started.probes > 0);
  assert.ok(claims.every((claim) => second.label(claim) === "verified M"));
});
