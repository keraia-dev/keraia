// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Handle, Sha256 } from "@keraia/schema";
import { releaseStatement } from "../../../kernel/src/release/release.ts";
import { PERSON, auditor } from "../../../kernel/test/document/support/desk.ts";
import { Gate, quoting, refOf } from "./support/gate.ts";

const EMPTY = { authorial: [], acceptedUnverified: [], signed: [], signedAgainstAuditor: [], overrides: [], acknowledged: [], rejected: [], retracted: [], webSources: [], glossaryTerms: [] };

/** The headings of the sections are signed on the way, so a test looks only at the claims that it names. */
function statement(gate: Gate, claims: readonly Handle[]) {
  const wanted = new Set(claims.map((claim) => refOf(gate, claim).claim));
  const { authorial, signed, ...rest } = releaseStatement(gate.input());
  return { ...rest, authorial: authorial.filter(({ claim }) => wanted.has(claim)), signed: signed.filter(({ claim }) => wanted.has(claim)) };
}

describe("what the signature under a release covers", () => {
  test("lists nothing for what the sources carry by themselves", () => {
    const gate = new Gate();
    const claim = gate.claim(quoting(gate.source()));
    assert.deepEqual(statement(gate, [claim]), EMPTY);
  });

  test("lists every word of the authors, everything kept without a verdict, and every signature with its decision", () => {
    const gate = new Gate();
    const passage = gate.source();
    const [quote, own, kept, read, undone] = [quoting(passage), "We looked at this.", `It helps [[${passage}]].`, `It helps a lot [[${passage}]].`, "We looked at that."].map((line) => gate.claim(line)) as [Handle, Handle, Handle, Handle, Handle];
    gate.audit({ [kept]: "inconclusive", [read]: "pass" });
    const decide = (claim: Handle, decision: Parameters<Gate["decide"]>[1]): Sha256 => { gate.decide(claim, decision); return gate.last("human.decided").hash; };
    decide(kept, "accept_unverified");
    const [first, second] = [decide(own, "sign"), decide(read, "sign")];
    decide(undone, "sign");
    decide(undone, "request_revision");
    assert.deepEqual(statement(gate, [quote, own, kept, read, undone]), {
      ...EMPTY, authorial: [refOf(gate, own), refOf(gate, undone)], acceptedUnverified: [refOf(gate, kept)],
      signed: [{ ...refOf(gate, own), decision: first }, { ...refOf(gate, read), decision: second }],
    }, "the last decision counts");
  });

  test("lists what a person decided against the auditor, against a result about a source, and against the text", () => {
    const gate = new Gate();
    const passage = gate.source();
    const doubtful = gate.source("doi:10.1000/doubt", { checks: { "D-ID": "ambiguous_match" } });
    const [against, lifted, refused, gone, withdrawn] = [`It helps [[${passage}]].`, quoting(doubtful), "We refuse this.", "We take this back.", "The model takes this back."].map((line) => gate.claim(line)) as [Handle, Handle, Handle, Handle, Handle];
    const check = gate.verdict(against, "M-SUPPORT-AUDIT", "fail");
    gate.signAgainst(against, check);
    const signature = gate.last("human.decided").hash;
    gate.override(lifted, "D-ID", "doi:10.1000/doubt", "no_identifier");
    gate.override(lifted, "D-ID", "doi:10.1000/doubt", "ambiguous_match");
    const override = gate.last("human.decided").hash;
    gate.decide(refused, "reject");
    gate.decide(gone, "retract");
    const taken = gate.last("human.decided").hash;
    gate.retract(withdrawn);
    assert.deepEqual(statement(gate, [against, lifted, refused, gone, withdrawn]), {
      ...EMPTY, signedAgainstAuditor: [{ ...refOf(gate, against), decision: signature, against: check, reason: "The table says so." }],
      overrides: [override], rejected: [{ ...refOf(gate, refused), label: "rejected", by: "H", flags: [] }], retracted: [{ ...refOf(gate, gone), decision: taken }],
    });
    gate.checkSource("doi:10.1000/doubt", "D-ID", "no_identifier");
    assert.equal(statement(gate, []).overrides.length, 1, "now the other one lifts it");
  });

  test("lists the obligations that a person accepted, as long as they are found", () => {
    const gate = new Gate();
    const claim = gate.claim(`It helps [[${gate.source()}]].`);
    gate.audit({ [claim]: "pass" }, { probes: "ffpp" });
    const obligation = gate.found("weak_auditor")[0]!;
    assert.deepEqual(statement(gate, []).acknowledged, []);
    gate.accept(obligation);
    assert.deepEqual(statement(gate, []).acknowledged, [{ obligation, decision: gate.last("human.decided").hash }]);
    gate.audit({}, { probes: "ffffffffff" });
    assert.deepEqual(statement(gate, []).acknowledged, []);
  });

  test("lists the web pages with the time of reading, the terms that exempted a number, and the signed plan", () => {
    const gate = new Gate({ policy: { human: { sign_plan: true }, numbers: { glossary: ["GPT-4", "ResNet-50"] } } });
    const page = gate.source("url:https://example.org/post", { origin: "web", stored: { url: "https://example.org/post", finalUrl: "https://example.org/post/", fetchedAt: "2026-12-02T09:00:00.000Z" } });
    const [web, own] = [gate.claim(quoting(page)), gate.claim("We asked GPT-4 about this.")];
    const { plan } = gate.last("plan.recorded").data;
    assert.equal("signedPlan" in statement(gate, []), false);
    gate.record({ type: "human.decided", actor: PERSON, session: gate.session, data: { decision: "sign_plan", plan } });
    assert.deepEqual(statement(gate, [web]), {
      ...EMPTY, webSources: [{ source: "url:https://example.org/post", url: "https://example.org/post/", fetchedAt: "2026-12-02T09:00:00.000Z" }],
      glossaryTerms: [{ term: "GPT-4", claims: [refOf(gate, own)] }], signedPlan: gate.last("human.decided").hash,
    });
    const free = new Gate();
    free.record({ type: "human.decided", actor: PERSON, session: free.session, data: { decision: "sign_plan", plan: free.last("plan.recorded").data.plan } });
    assert.equal("signedPlan" in statement(free, []), false, "nobody asked for that signature");
  });

  test("does not depend on who is asked first", () => {
    const gate = new Gate();
    const claim = gate.claim(`It helps [[${gate.source()}]].`);
    gate.audit({ [claim]: "pass" }, { by: auditor("judge-1-new") });
    assert.deepEqual(releaseStatement(gate.input()), releaseStatement({ ...gate.input(), of: (projection) => gate.ledger.project({ ...projection }) }));
  });
});
