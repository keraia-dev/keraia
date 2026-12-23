// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { LONG, copyWhen, isTrue, newReview, serve, verdictsOf, verifiers } from "./support.ts";

const isAudit = ({ data }: { data: { code: string } }) => data.code === "M-SUPPORT-AUDIT";

test("AUDIT-17 50 claims: four questions at once, a crash after 20 verdicts, and the next audit asks 30 and its own probes", LONG, async () => {
  const { root, claims } = newReview({ claims: 50 });
  let [now, most] = [0, 0];
  const models = verifiers({
    async gate() {
      most = Math.max(most, ++now);
      await new Promise((resolve) => { setImmediate(resolve); });
      now -= 1;
    },
  });
  // Also not more than are answered at once: they would wait in front of what the agent asks.
  let given = 0;
  const first = await serve({ root }, { models, calling: (open) => { given = Math.max(given, open); } });
  let recorded = 0;
  const copies = copyWhen(first, (events) => events.some((event) => event.type === "check.recorded" && isAudit(event) && ++recorded === 20));
  /** What a client sees of the job after each result, next to what that was. */
  const seen: { phase: string; done: number; total: number | undefined }[] = [];
  first.records.writer.onDurable(() => {
    const [started] = first.events("audit.started");
    const progress = started && first.core.jobs.view(started.id)?.progress;
    if (progress) seen.push({ phase: progress.phase, done: progress.done, total: progress.total });
  });
  await first.submit();
  await first.until("audit.completed");
  assert.deepEqual([most, given], [4, 4]);

  const { probes } = first.events("audit.started")[0]!.data;
  const planned = first.events("probe.recorded").filter(({ data }) => data.kind !== "opposite").map(({ data }) => data);
  assert.equal(planned.filter(({ control }) => !control).length, 10);
  assert.equal(probes, planned.length, "the honest questions are announced and paid for like all others");
  assert.equal(seen.at(-1)!.done, 50 + probes);
  assert.deepEqual(new Set(seen.map(({ phase, total }) => `${phase} of ${total}`)), new Set([`checking claims of ${50 + probes}`]), "claims and probes are counted together");
  assert.ok(seen.every(({ done }, n) => n === 0 || done - seen[n - 1]!.done >= 0));
  // Every verdict is recorded when it comes, and not with the others at the end.
  const commands = first.events("check.recorded").filter(isAudit).map(({ command }) => command?.key);
  assert.equal(new Set(commands).size, 50);

  const second = await serve({ root: copies[0]! });
  assert.equal(verdictsOf(second.events("check.recorded")).length, 20);
  await second.audit();
  await second.until("audit.completed", 2);
  const [, started] = second.events("audit.started");
  assert.equal(started!.data.claims.length, 30);
  assert.equal(second.models.asked("judge").filter(isTrue).length, 30);
  const own = second.events("probe.recorded").filter(({ data }) => data.audit === started!.data.audit && data.kind !== "opposite");
  assert.equal(own.length, started!.data.probes);
  assert.ok(claims.every((claim) => second.label(claim) === "verified M"));
});

test("AUDIT-17 a question is written when it is asked: none lies in memory or in the ledger before", async () => {
  const { root } = newReview({ claims: 12 });
  const gate = Promise.withResolvers<void>();
  const server = await serve({ root }, { models: verifiers({ gate: () => gate.promise }) });
  await server.submit();
  await server.until("model.requested", 4);
  // Whatever else could be asked would have been by now.
  for (let turn = 0; turn < 5; turn++) await server.seams.clock.turn();
  assert.equal(server.events("model.requested").length, 4);
  gate.resolve();
  await server.until("audit.completed");
});
