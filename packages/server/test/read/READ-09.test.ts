// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { relationOf } from "@keraia/host";
import type { Actor } from "@keraia/schema";
import type { VerifierIdentity } from "../../src/contract/index.ts";
import { KERNEL } from "./events.ts";
import { Desk, TEXT, mixedDocument, serve } from "./support.ts";

const judge = (family: string, model = "judge-1"): Actor => ({ kind: "model", role: "auditor", provider: "faux", model, family });

/** A paraphrase by `faux/a` that an auditor of this family has passed. `declared`: its answer did not name the family. */
async function audited(family: string, declared = false) {
  const desk = new Desk({ auditor: true });
  const [evidence] = desk.paper({ text: TEXT, section: "results" });
  const handle = desk.line(`It is better [[${evidence}]].`).handle!;
  const claim = desk.view.claim(handle)!.id;
  const call = desk.id();
  desk.startAudit();
  const traffic = desk.blobs.put("{}", { class: "model_traffic", sources: [] });
  desk.record(
    { type: "model.requested", actor: KERNEL, session: desk.session, data: { call, attempt: 1, role: "auditor", provider: "faux", model: "judge-1", family: "faux/b", params: traffic } },
    { type: "model.responded", actor: judge(family), session: desk.session, data: { call, attempt: 1, outcome: "ok", stop: "end", model: "judge-1", family, ...(declared && { familyDeclared: true }), raw: traffic } },
  );
  desk.verdict(handle, "M-SUPPORT-AUDIT", "pass", judge(family), { method: { call } as never });
  desk.endAudit();
  const server = await serve(desk);
  const shown = (await server.client.call("getClaim", { params: { claim } })).ok();
  const document = (await server.client.call("getDocument", { params: { document: "review" } })).ok();
  return { server, shown, document, identity: shown.vector.auditor?.identity };
}

test("READ-09 the relation comes from what the answers said, and nobody knows it if one of them did not say", async () => {
  const relations: [family: string, declared: boolean, relation: VerifierIdentity["relation"]][] = [["faux/b", false, "different"], ["faux/a", false, "same"], ["unknown", false, "unknown"], ["faux/b", true, "unknown"]];
  for (const [family, declared, relation] of relations) {
    const { shown, document, identity } = await audited(family, declared);
    // The configuration says judge-1 of faux/b every time. The answer decides.
    assert.deepEqual([identity?.method, identity?.provider, identity?.model, identity?.family, identity?.relation, identity?.familyDeclared], ["llm", "faux", "judge-1", family, relation, declared || undefined], family);
    assert.deepEqual([shown.label, shown.by], ["verified", "M"]);
    assert.equal(document.lastAudit?.auditor.relation, relation, `header: ${family}`);
  }
});

test("READ-09 the table of relations", () => {
  const cases: [string, string[], string[], string][] = [
    ["b", ["a"], [], "different"], ["a", ["a"], [], "same"], ["a", ["a", "c"], [], "same"], ["b", ["a", "unknown"], [], "unknown"], ["unknown", ["a"], [], "unknown"], ["b", [], [], "unknown"],
    ["b", ["a"], ["b"], "unknown"], ["b", ["a"], ["a"], "unknown"], ["a", ["a"], ["a"], "same"],
  ];
  for (const [family, writers, declared, relation] of cases) assert.equal(relationOf(family, new Set(writers), new Set(declared)), relation, `${family} on ${writers.join()}`);
});

test("READ-09 no label that somebody gave stands without its class, and every one equals the oracle", async () => {
  const { desk, digits, open, idOf } = mixedDocument();
  desk.decide(digits, "sign");
  desk.verdict(open, "M-SUPPORT-CHECK", "pass");
  desk.decide(open, "accept_unverified");
  const server = await serve(desk);
  const { items, cursor } = (await server.client.call("listClaims")).ok();
  const labels = server.oracle(cursor);
  for (const { claim, label, by } of items) {
    if (label === "verified" || label === "rejected") assert.ok(by, `${label} without a class`);
    assert.equal(by, labels.get(claim)!.by);
  }
  // A verdict of the checker is shown for what it is, and verifies nothing.
  const shown = (await server.client.call("getClaim", { params: { claim: idOf(open) } })).ok();
  assert.notEqual(shown.label, "verified");
  assert.equal(shown.vector.checker?.state, "pass");
});

test("READ-09 before anybody has judged, the auditor is only what the settings say", async () => {
  const desk = new Desk({ auditor: true });
  const [evidence] = desk.paper({ text: TEXT, section: "results" });
  desk.line(`It is better [[${evidence}]].`);
  const server = await serve(desk);
  const { auditor } = (await server.client.call("getDocument", { params: { document: "review" } })).ok();
  assert.deepEqual([(auditor as VerifierIdentity).familyDeclared, (auditor as VerifierIdentity).relation], [true, "unknown"]);
});
