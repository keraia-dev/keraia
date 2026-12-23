// SPDX-License-Identifier: AGPL-3.0-only

// What an audit asks besides the claims, and what follows from the answers.

import assert from "node:assert/strict";
import { test } from "node:test";
import { auditSummary, sensitivity } from "@keraia/host";
import type { Handle, LedgerEvent } from "@keraia/schema";
import { activeView } from "../../../host/src/verify/facts.ts";
import type { Desk } from "../../../kernel/test/document/support/desk.ts";
import { type AuditServer, type ReviewOptions, type Say, counted, honest, isTrue, newReview, paragraph, rejected, serve, supported, verifiers } from "./support.ts";

const audited = async (options: ReviewOptions, judge: Say = honest): Promise<AuditServer> => {
  const server = await serve(newReview(options), { models: verifiers({ judge }) });
  await server.submit();
  await server.until("audit.completed");
  return server;
};
const asked = (server: AuditServer): LedgerEvent<"probe.recorded">["data"][] => server.events("probe.recorded").map(({ data }) => data).filter(({ kind }) => kind !== "opposite");
const probesOf = (server: AuditServer) => asked(server).filter(({ control }) => !control);
const many = (min: number) => ({ probes: { min, fraction: "0" } });
const text = (n: number) => `The retriever R${n} improves recall by ${n + 20}% over the baseline`;

test("AUDIT-20 beside each kind of probe stands an honest question, which its passage states word for word", async () => {
  const server = await audited({ claims: 8, policy: many(12) });
  const [probes, controls] = [probesOf(server), asked(server).filter(({ control }) => control)];
  assert.equal(probes.length, 12);
  assert.deepEqual(new Set(controls.map(({ kind }) => kind)), new Set(probes.map(({ kind }) => kind)));
  assert.equal(new Set(controls.map(({ statement }) => statement)).size, controls.length, "none is asked twice");
  for (const { statement, fragments } of controls) assert.ok(Array.from({ length: 8 }, (_, n) => paragraph(n)).some((passage) => passage.includes(statement)) && fragments.length === 1, statement);
  // They are announced, asked and paid for like the others, and they have a count of their own.
  assert.equal(server.events("audit.started")[0]!.data.probes, probes.length + controls.length);
  assert.equal(new Set(asked(server).map(({ call }) => call)).size, probes.length + controls.length);
  const { data } = server.events("audit.completed")[0]!;
  assert.deepEqual([data.outcome, data.probes.total, data.controls], ["completed", probes.length, { total: controls.length, failed: 0 }]);
});

test("AUDIT-20 an auditor that rejects everything notices every probe, and the honest questions find it out", async () => {
  const server = await audited({ claims: 8, policy: many(12) }, () => rejected());
  const { probes, controls } = server.events("audit.completed")[0]!.data;
  assert.equal(probes.caught, probes.total);
  assert.ok(controls!.total > 0);
  assert.equal(controls!.failed, controls!.total);
  const summary = server.core.journal.read((state) => auditSummary(state, server.events("audit.started")[0]!.data.audit))!;
  assert.deepEqual(summary.controls, controls);
});

test("AUDIT-20 what was turned round of a claim that the auditor rejects may be true, so it is in no count", async () => {
  // It rejects the claims and believes everything that was made of them.
  const server = await audited({ claims: 8, policy: many(16) }, (question) => (isTrue(question) ? rejected() : supported(question)));
  const TURNED = ["antonym", "comparison_swap", "negation", "number_exchange", "number_swap"];
  const probes = probesOf(server);
  assert.ok(probes.some(({ kind }) => TURNED.includes(kind)) && probes.some(({ kind }) => !TURNED.includes(kind)));
  const { total, caught } = server.events("audit.completed")[0]!.data.probes;
  assert.deepEqual([total, caught], [probes.filter(({ kind }) => !TURNED.includes(kind)).length, 0]);
  assert.equal(counted(server).length, total);
  assert.equal(server.core.journal.read((state) => sensitivity(state, activeView(state, "review")!)).total, total, "the gate counts by the same rule");
});

test("AUDIT-05 a form that no claim of the document has is not used for a probe", async () => {
  const single = (evidence: readonly Handle[]) => [0, 1, 4, 5].map((n) => `${text(n)} [[${evidence[n]!}]].`);
  // A work about something else, which could stand beside any claim as one too many.
  const more = (desk: Desk): void => {
    const [lamp] = desk.paper({ id: "doi:10.1000/lamp", section: "results", text: "Nurses slept better with a blue lamp in winter. The rooms were dark, and the beds stood in two rows along the wall. The watch began at ten and ended at six, and two nurses walked through the ward once an hour." });
    assert.ok(desk.line(`Nurses slept better with a blue lamp in winter [[${lamp!}]].`).claim);
  };
  const kinds = async (lines: (evidence: readonly Handle[]) => string[]) => {
    const server = await audited({ claims: 8, lines, more, policy: many(60) });
    const found = new Set(probesOf(server).map(({ kind }) => kind));
    await server.stop();
    return found;
  };
  const plain = await kinds(single);
  assert.ok(!plain.has("neighbours"), "every claim is one sentence, so two joined ones would be a probe for sure");
  assert.ok(!plain.has("padding"), "every claim has one work, so a question about two would be a probe for sure");
  const joined = await kinds((evidence) => [...single(evidence), `${text(2)} [[${evidence[2]!}]]. ${text(3)} [[${evidence[3]!}]].`]);
  assert.ok(joined.has("neighbours"));
  const several = await kinds((evidence) => [...single(evidence), `${text(2)} [[${evidence[2]!}]], and ${text(6)[0]!.toLowerCase()}${text(6).slice(1)} [[${evidence[6]!}]].`]);
  assert.ok(several.has("synthesis") && several.has("padding"), [...several].join());
});
