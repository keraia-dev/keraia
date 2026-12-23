// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { sensitivity } from "@keraia/host";
import { activeView } from "../../../host/src/verify/facts.ts";
import { type AuditServer, LONG, type Say, type Seen, type Written, copyWhen, counted, honest, isMoved, isTrue, newReview, rejected, serve, verdictsOf, verifiers } from "./support.ts";

const CLAIMS = 20;
const isAudit = ({ data }: { data: { code: string } }) => data.code === "M-SUPPORT-AUDIT";
/** The auditor rejects the first claim, and is right about everything else. */
const judge = (claims: readonly Written[]): Say => (question) => (question.statement === claims[0]!.statement ? rejected() : honest(question));

const measured = (server: AuditServer) => server.events("probe.recorded").filter(({ data }) => data.kind !== "opposite");
const noticed = (server: AuditServer) => server.core.journal.read((state) => sensitivity(state, activeView(state, "review")!));
/** Claims with a verdict, by their verdicts. */
const verdicts = (server: AuditServer) => new Map(verdictsOf(server.events("check.recorded")).map((text) => text.split(" ") as [string, string]));

/** What has to hold after an audit was cut off, and that the next one does the rest. */
async function goesOn(server: AuditServer, claims: readonly Written[], from: { asked: number }): Promise<void> {
  const [ended] = server.events("audit.completed");
  const given = verdicts(server);
  const count = (verdict: string) => [...given.values()].filter((found) => found === verdict).length;
  assert.equal(ended!.data.outcome, "aborted");
  assert.deepEqual(ended!.data.verdicts, { pass: count("pass"), fail: count("fail"), inconclusive: 0 });
  const probes = counted(server);
  assert.deepEqual([ended!.data.probes.total, ended!.data.probes.caught], [probes.length, probes.filter(({ data }) => data.verdict === "fail").length]);
  for (const claim of claims) assert.equal(server.label(claim), given.get(claim.id) === "fail" ? "rejected M not_supported" : "pending M-SUPPORT-AUDIT");
  // What an audit that was cut off has noticed settles nothing.
  assert.deepEqual([noticed(server).total, noticed(server).rate], [0, null]);

  await server.audit();
  await server.until("audit.completed", 2);
  const [, second] = server.events("audit.started");
  assert.deepEqual(new Set(second!.data.claims.map(({ claim }) => claim)), new Set(claims.filter(({ id }) => !given.has(id)).map(({ id }) => id)));
  const again = server.models.asked("judge").slice(from.asked).filter((question) => isTrue(question));
  const missing = new Set(claims.filter(({ id }) => !given.has(id)).map(({ statement }) => statement));
  assert.deepEqual(again.map(({ statement }) => statement).toSorted(), [...missing].toSorted(), "no verdict is asked for twice");
  assert.equal(verdictsOf(server.events("check.recorded")).length, CLAIMS);
  assert.equal(server.events("audit.completed")[1]!.data.outcome, "completed");
  assert.deepEqual(claims.map((claim) => server.label(claim)), claims.map((_, n) => (n === 0 ? "rejected M not_supported" : "verified M")));
  assert.equal(noticed(server).total, counted(server, second!.data.audit).length, "over the probes of the completed audit alone");
}

for (const k of [0, 1, 7, 20]) {
  test(`AUDIT-11 a crash after verdict ${k} of ${CLAIMS}`, LONG, async () => {
    const { root, claims } = newReview({ claims: CLAIMS });
    // One probe waits for the last verdict, so that this one is not the end of everything.
    const [all, held] = [Promise.withResolvers<void>(), new Set<string>()];
    const gate = (_: string, question: Seen) => (isMoved(question) && held.size < 1 ? (held.add(question.statement), all.promise) : undefined);
    const first = await serve({ root }, { models: verifiers({ judge: judge(claims), gate }) });
    void first.until("check.recorded", CLAIMS, isAudit).then(() => all.resolve());
    let recorded = 0;
    const copies = copyWhen(first, (events) => events.some((event) => (k === 0 ? event.type === "audit.started" : event.type === "check.recorded" && isAudit(event) && ++recorded === k)));
    await first.submit();
    await first.until("audit.completed");
    const second = await serve({ root: copies[0]! }, { models: verifiers({ judge: judge(claims) }) });
    assert.equal(verdicts(second).size, k);
    // Also with all verdicts, an audit without all its probes was cut off.
    assert.ok(measured(second).length < second.events("audit.started")[0]!.data.probes);
    assert.equal(second.models.asked("judge").length, 0, "a start pays for nothing");
    await goesOn(second, claims, { asked: 0 });
  });
}

test("AUDIT-11 somebody cancels the audit", async () => {
  const { root, claims } = newReview({ claims: CLAIMS });
  const server = await serve({ root }, { models: verifiers({ judge: judge(claims) }) });
  let recorded = 0;
  server.records.writer.onDurable(({ events }) => {
    if (events.some((event) => event.type === "check.recorded" && isAudit(event) && ++recorded === 7)) assert.equal(server.core.jobs.cancel(server.events("audit.started")[0]!.id), "asked");
  });
  await server.submit();
  await server.until("audit.completed");
  assert.ok(verdicts(server).size >= 7 && verdicts(server).size < CLAIMS);
  await goesOn(server, claims, { asked: server.models.asked("judge").length });
});

test("AUDIT-11 the money is gone in the middle of the audit", async () => {
  const { root, claims } = newReview({ claims: CLAIMS });
  let left = 12;
  const server = await serve({ root }, { models: verifiers({ judge: (question) => (left-- > 0 ? judge(claims)(question) : { steps: [{ fail: "quota" }] }) }) });
  await server.submit();
  await server.until("audit.completed");
  assert.ok(verdicts(server).size > 0 && verdicts(server).size < CLAIMS);
  // Nobody asked for the rest once it was clear that no answer would come.
  assert.ok(server.models.asked("judge").length <= 12 + 4);
  left = Infinity;
  await goesOn(server, claims, { asked: server.models.asked("judge").length });
});
