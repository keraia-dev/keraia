// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { newReview, serve, statementFor, verifiers } from "./support.ts";

test("AUDIT-14 an audit keeps its list, and what is handed in meanwhile gets an audit of its own afterwards", async () => {
  const { root, claims, evidence } = newReview({ claims: 20 });
  // Everything after the seventh verdict waits.
  const gate = Promise.withResolvers<void>();
  let held = false;
  const server = await serve({ root }, { models: verifiers({ gate: () => (held ? gate.promise : undefined) }) });
  const seven = server.until("check.recorded", 7, ({ data }) => data.code === "M-SUPPORT-AUDIT");
  let verdicts = 0;
  server.records.writer.onDurable(({ events }) => { if (events.some(({ type }) => type === "check.recorded") && ++verdicts === 7) held = true; });
  await server.submit();
  await seven;
  const revised = [claims[2]!, claims[9]!, claims[17]!];
  for (const claim of revised) {
    const n = claims.indexOf(claim);
    await server.revise(claim, `${statementFor(n)} in that setting [[${evidence[n]!}]].`);
  }
  await server.submit();
  assert.equal(server.events("audit.started").length, 1, "there is one audit of a document at a time");
  gate.resolve();
  await server.until("audit.completed", 2);

  const [first, second] = server.events("audit.started");
  const list = (event: typeof first) => event!.data.claims.map(({ claim, version }) => `${claim} ${version}`).toSorted();
  assert.deepEqual(list(first), claims.map(({ id }) => `${id} 1`).toSorted());
  assert.deepEqual(list(second), revised.map(({ id }) => `${id} 2`).toSorted());
  assert.ok(server.events("audit.completed")[0]!.seq < second!.seq);
  assert.deepEqual(server.events("audit.completed").map(({ data }) => [data.outcome, data.verdicts.pass]), [["completed", 20], ["completed", 3]]);
  // Verdicts for versions that were replaced are recorded for these versions.
  const given = server.events("check.recorded").filter(({ data }) => data.code === "M-SUPPORT-AUDIT").map(({ data }) => ("claim" in data.target ? `${data.target.claim} ${data.target.version}` : ""));
  assert.deepEqual(given.toSorted(), [...list(first), ...list(second)].toSorted());
  assert.ok(claims.every((claim) => server.label(claim) === "verified M"));
});

test("AUDIT-14 what the agent writes after it has handed in waits until it hands in again", async () => {
  const { root, evidence } = newReview({ claims: 2 });
  const server = await serve({ root });
  await server.submit();
  await server.until("audit.completed");
  const [line] = await server.write([`${statementFor(0)} on 500 questions [[${evidence[0]!}]].`]);
  await server.begin({});
  assert.equal(server.events("audit.started").length, 1);
  await server.submit();
  await server.until("audit.completed", 2);
  assert.deepEqual(server.events("audit.started")[1]!.data.claims, [line!.claim]);
});
