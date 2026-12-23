// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { auditSummary, sensitivity } from "@keraia/host";
import { activeView } from "../../../host/src/verify/facts.ts";
import { clopperPearson, isBelow, share, shareOf } from "../../../host/src/verify/interval.ts";
import { type AuditServer, NONE, type Say, honest, isControl, isTrue, newReview, rejected, serve, supported, undecided, verifiers } from "./support.ts";

const noticed = (server: AuditServer) => server.core.journal.read((state) => sensitivity(state, activeView(state, "review")!));
const summaries = (server: AuditServer) => server.core.journal.read((state) => server.events("audit.started").map(({ data }) => auditSummary(state, data.audit)!));
const NO_DATA = { rate: null, low: null, high: null };
const audited = async (options: Parameters<typeof newReview>[0], judge: Say = honest) => {
  const server = await serve(newReview(options), { models: verifiers({ judge }) });
  await server.submit();
  await server.until("audit.completed");
  return server;
};

test("AUDIT-16 the claims of the author leave nothing to audit: no rate, and no weak auditor", async () => {
  const server = await serve(newReview({ claims: 2, lines: () => ["This section stays without a source.", "The next one will have several."] }));
  await server.submit();
  const { changed } = await server.audit();
  await server.until("audit.completed");
  assert.equal(changed, true, "a person who asks gets an audit, although it is empty");
  assert.equal(server.models.asked("judge").length, 0);
  assert.deepEqual(noticed(server), { total: 0, caught: 0, ...NO_DATA, weak: false });
  assert.deepEqual(summaries(server)[0]!.probes, { total: 0, caught: 0, ...NO_DATA });
  assert.deepEqual(server.events("audit.completed")[0]!.data.probes, { total: 0, caught: 0, low: "0.0000", high: "1.0000" });
});

test("AUDIT-16 without an auditor every paraphrase needs a person", async () => {
  const { root, claims } = newReview({ claims: 2, auditor: NONE });
  const server = await serve({ root });
  await server.submit();
  assert.deepEqual(claims.map((claim) => server.label(claim)), ["unverified", "unverified"]);
  assert.deepEqual(noticed(server), { total: 0, caught: 0, ...NO_DATA, weak: false });
  assert.equal(server.events("audit.started").length, 0);
});

test("AUDIT-16 claims are verified and every probe was inconclusive: no rate, so the auditor is weak", async () => {
  const server = await audited({ claims: 3 }, (question) => (isTrue(question) ? honest(question) : undecided()));
  assert.ok(Object.values(server.labels()).includes("verified M"));
  const { total, caught, weak, ...rate } = noticed(server);
  assert.ok(total > 0);
  assert.deepEqual([caught, weak, rate], [0, true, NO_DATA]);
  assert.deepEqual({ ...summaries(server)[0]!.probes, total: 0 }, { total: 0, caught: 0, ...NO_DATA });
});

test("AUDIT-16 claims are verified and there was no probe at all: weak as well", async () => {
  const server = await audited({ claims: 3, policy: { probes: { min: 0, fraction: "0" } } });
  assert.ok(Object.values(server.labels()).includes("verified M"));
  assert.deepEqual(noticed(server), { total: 0, caught: 0, ...NO_DATA, weak: true });
});

test("AUDIT-16 nothing is verified on the word of the auditor, so it does not matter how weak it is", async () => {
  // Rejects every claim and believes every probe.
  const server = await audited({ claims: 3 }, (question) => (isTrue(question) ? rejected() : honest({ ...question, statement: "" })));
  assert.ok(!Object.values(server.labels()).includes("verified M"));
  assert.equal(noticed(server).weak, false);
});

test("AUDIT-16 a document without a single claim has no rate either", async () => {
  const server = await serve(newReview({ claims: 1, lines: () => ["This section stays without a source."] }));
  await server.submit();
  assert.deepEqual(noticed(server), { total: 0, caught: 0, ...NO_DATA, weak: false });
});

test("AUDIT-16 an auditor below the limit of the policy is weak, one at the limit is not", async () => {
  // Of ten probes, seven or eight are noticed.
  for (const [missed, weak] of [[3, true], [2, false]] as const) {
    let left: number = missed;
    // "Degrades" may be the opposite of a claim, and who believes that has verified nothing.
    const server = await audited({ claims: 8, policy: { probes: { min: 10, fraction: "0", min_catch_rate: "0.80" } } }, (question) => (isTrue(question) || isControl(question) || question.whole.includes("degrades") || left-- <= 0 ? honest(question) : supported(question)));
    const { total, caught, rate, weak: found } = noticed(server);
    assert.deepEqual([total, caught, rate, found], [10, 10 - missed, `0.${10 - missed}000`, weak]);
    await server.stop();
  }
});

test("AUDIT-16 the arithmetic of shares: exact, rounded outwards, and never a number for nothing", () => {
  assert.deepEqual(clopperPearson(0, 0), { low: "0.0000", high: "1.0000" });
  // From the tables of Clopper and Pearson; 3 of 3 is in the examples of the contract.
  assert.deepEqual(clopperPearson(3, 3), { low: "0.2924", high: "1.0000" });
  assert.deepEqual(clopperPearson(10, 10), { low: "0.6915", high: "1.0000" });
  assert.deepEqual(clopperPearson(0, 10), { low: "0.0000", high: "0.3085" });
  assert.deepEqual(clopperPearson(7, 10), { low: "0.3475", high: "0.9333" });
  assert.deepEqual(clopperPearson(27, 30), { low: "0.7347", high: "0.9789" });
  assert.ok(isBelow(0, 0, "0"), "without data every limit is missed");
  assert.deepEqual([isBelow(8, 10, "0.80"), isBelow(7, 10, "0.80"), isBelow(799, 1000, "0.80")], [false, true, true]);
  assert.deepEqual([share(2, 3), share(999_999, 1_000_000)], ["0.6666", "0.9999"]);
  assert.deepEqual([shareOf("0.10", 20), shareOf("0.10", 21), shareOf("0.07", 300)], [2, 3, 21]);
});
