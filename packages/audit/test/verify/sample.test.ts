// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { ClaimRef, EventData, Handle, Sha256, Ulid } from "@keraia/schema";
import { hashJson } from "../../../kernel/src/core/index.ts";
import { documentIr } from "../../../kernel/src/document/index.ts";
import { auditResult, drawSample, nextSample } from "../../../kernel/src/release/release.ts";
import { KERNEL, MODEL, auditor } from "../../../kernel/test/document/support/desk.ts";
import { Gate, refOf } from "./support/gate.ts";

const vectors = JSON.parse(readFileSync(join(import.meta.dirname, "../../../../conformance/vectors/statistics.json"), "utf8")) as { draws: { audit: Sha256; ir: Sha256; seed: Sha256; population: ClaimRef[]; size: number; claims: ClaimRef[] }[] };

/** Statements in one section, confirmed by the auditor alone. */
function confirmed(size: number, count: number): { gate: Gate; claims: Handle[]; more: (count: number) => Handle[] } {
  const gate = new Gate({ policy: { human: { sample_size: size } } });
  const passage = gate.source();
  let written = 0;
  const more = (count: number) => {
    const claims = Array.from({ length: count }, () => gate.claim(`It helps in the case ${"i".repeat(++written)} [[${passage}]].`));
    gate.audit(Object.fromEntries(claims.map((claim) => [claim, "pass" as const])));
    return claims;
  };
  return { gate, claims: more(count), more };
}
const unreviewed = (gate: Gate) => gate.found("sample_unreviewed");

describe("the sample that a person reads", () => {
  test("is drawn as in the published vectors", () => {
    assert.ok(vectors.draws.length > 3);
    for (const { audit, ir, seed, population, size, claims } of vectors.draws) {
      assert.equal(hashJson([audit, ir]), seed);
      assert.deepEqual(drawSample(seed, population, size), claims);
    }
  });

  test("comes from what the auditor alone confirmed, in the order of the document, with a seed that nobody chose", () => {
    const gate = new Gate({ policy: { human: { sample_size: 2 } } });
    const passage = gate.source();
    const write = (section: string, words: string) => { const claim = gate.write(`It helps in ${words} [[${passage}]].`, { section, mode: "append" }).lines.at(-1)!.handle!; return claim; };
    const last = write("limits", "vision");
    const [first, second] = [write("results", "speech"), write("results", "text")];
    const [signed, refused] = [write("results", "music"), write("results", "chess")];
    gate.audit({ [last]: "pass", [first]: "pass", [second]: "pass", [signed]: "pass", [refused]: "fail" });
    gate.decide(signed, "sign");
    const population = [first, second, last].map((claim) => refOf(gate, claim));
    const seed = hashJson([gate.last("audit.completed").hash, hashJson(documentIr(gate.view))]);
    assert.deepEqual(gate.draw(), { release: gate.release, seed, population, claims: drawSample(seed, population, 2) });
    assert.equal(gate.draw(), null, "once is enough");
  });

  test("grows with another audit by the share of the first draw, and is never drawn again", () => {
    const { gate, claims, more } = confirmed(2, 5);
    const drawn = gate.draw()!.claims;
    assert.equal(drawn.length, 2);
    for (const claim of claims.filter((claim) => drawn.some((ref) => ref.claim === refOf(gate, claim).claim))) gate.decide(claim, "reject");
    assert.deepEqual([gate.draw(), unreviewed(gate)], [null, []], "the population has shrunk, the sample stays");
    const later = more(3).map((claim) => refOf(gate, claim));
    const draw = gate.draw()!;
    assert.deepEqual([draw.population, draw.claims.length], [later, 2], "3 · 2/5, rounded up");
    gate.record({ type: "release.started", actor: KERNEL, session: gate.session, data: { release: gate.id(), document: "review" } });
    assert.equal(nextSample({ ...gate.input(), release: gate.id() })!.population.length, 6, "another release has a sample of its own");
  });

  test("has at least one statement, whatever the policy says, and none if the auditor alone confirmed nothing", () => {
    const { gate, claims } = confirmed(0, 3);
    assert.equal(nextSample(gate.input())!.claims.length, 1);
    for (const claim of claims) gate.decide(claim, "sign");
    assert.deepEqual([nextSample(gate.input()), unreviewed(gate)], [null, []]);
  });

  test("waits until every answer is there: a draw from the first few would set its share for all the others", () => {
    const { gate, more } = confirmed(2, 2);
    const passage = gate.source("doi:10.1000/late", { checks: { "D-RETRACT": "offline" } });
    gate.claim(`It helps the most [[${passage}]].`);
    assert.deepEqual([nextSample(gate.input()), unreviewed(gate)], [null, []], "a registry is silent, and the auditor has not seen the new statement");
    more(18);
    assert.deepEqual([nextSample(gate.input()), gate.found("audit_missing")], [null, [{ code: "audit_missing", count: 1 }]]);
    gate.checkSource("doi:10.1000/late", "D-RETRACT", "pass");
    more(1);
    gate.audit(Object.fromEntries([...gate.view.claims.values()].filter(({ slot }) => slot === "body").map(({ handle }) => [handle!, "pass" as const])));
    assert.deepEqual([gate.draw()!.population.length, unreviewed(gate).length], [22, 2]);
  });

  test("is missed if the gate forgot to draw it", () => {
    const { gate } = confirmed(2, 5);
    assert.deepEqual(gate.open, [{ code: "sample_unreviewed", count: 2 }]);
    gate.draw();
    assert.equal(unreviewed(gate).length, 2);
    assert.ok(unreviewed(gate).every(({ claim, count }) => claim && count === undefined));
  });

  test("is read when a person has decided on what was drawn, or when that is gone", () => {
    const settled: Record<string, (gate: Gate, claim: Handle, passage: Handle) => void> = {
      sign: (gate, claim) => gate.decide(claim, "sign"),
      reject: (gate, claim) => gate.decide(claim, "reject"),
      accept_unverified: (gate, claim) => gate.decide(claim, "accept_unverified"),
      request_revision: (gate, claim) => gate.decide(claim, "request_revision"),
      retract: (gate, claim) => gate.decide(claim, "retract"),
      "another version": (gate, claim, passage) => { gate.revise(claim, `It hardly helps [[${passage}]].`); gate.audit({ [claim]: "fail" }); },
      "taken out by the model": (gate, claim) => { gate.retract(claim); },
    };
    const open: typeof settled = {
      nothing: () => {},
      "the word of a model": (gate, claim) => gate.decide(claim, "sign", MODEL),
      "an override": (gate, claim) => gate.override(claim, "D-ID", "doi:10.1000/dense", "ambiguous_match"),
    };
    for (const [name, act] of Object.entries({ ...settled, ...open })) {
      const gate = new Gate();
      const passage = gate.source();
      const claim = gate.claim(`It helps [[${passage}]].`);
      gate.audit({ [claim]: "pass" });
      gate.draw();
      act(gate, claim, passage);
      assert.equal(unreviewed(gate).length, name in settled ? 0 : 1, name);
    }
  });

  test("of one branch says nothing about another, where the same number may stand for other words", () => {
    const { gate } = confirmed(2, 2);
    const other = gate.branch();
    gate.draw();
    gate.session = other;
    assert.equal(nextSample(gate.input())!.population.length, 2);
  });
});

describe("how an audit ended", () => {
  /** An audit with a plan, as the kernel records it. */
  function planned(gate: Gate, claims: readonly Handle[], probes: number): Ulid {
    const audit = gate.id();
    gate.record({ type: "audit.started", actor: KERNEL, session: gate.session, data: { audit, document: "review", trigger: "submit", seed: `sha256:${"0".repeat(64)}`, auditor: gate.view.auditor, claims: claims.map((claim) => refOf(gate, claim)), probes } });
    return audit;
  }
  const verdict = (gate: Gate, claim: Handle, verdict: "pass" | "fail" | "inconclusive", reason: "timeout" | "cannot_determine" = "cannot_determine", version = refOf(gate, claim).version): void => {
    const common = { check: gate.id(), target: { claim: refOf(gate, claim).claim, version }, code: "M-SUPPORT-AUDIT" as const, algorithm: "support@1", inputs: [], flags: [] };
    gate.record({ type: "check.recorded", actor: auditor(), session: gate.session, data: verdict === "pass" ? { ...common, verdict } : { ...common, verdict, reason: verdict === "fail" ? "not_supported" : reason } });
  };
  const ended = (gate: Gate, audit: Ulid): EventData<"audit.completed"> => auditResult(gate.input(), audit);
  const desk = () => { const gate = new Gate(); const passage = gate.source(); return { gate, claims: ["speech", "text", "vision"].map((field) => gate.claim(`It helps in ${field} [[${passage}]].`)) as [Handle, Handle, Handle] }; };

  test("follows from what was recorded: verdicts, probes, the interval, and what the checker had let through", () => {
    const { gate, claims: [a, b, c] } = desk();
    gate.verdict(a, "M-SUPPORT-CHECK", "pass");
    gate.verdict(b, "M-SUPPORT-CHECK", "pass");
    gate.verdict(c, "M-SUPPORT-CHECK", "fail");
    const audit = planned(gate, [a, b, c], 4);
    verdict(gate, a, "pass");
    verdict(gate, b, "fail");
    verdict(gate, c, "fail");
    gate.probe(audit, "ffpi");
    gate.probe(audit, "pp", auditor(), "opposite");
    assert.deepEqual(ended(gate, audit), { audit, outcome: "completed", verdicts: { pass: 1, fail: 2, inconclusive: 0 }, probes: { total: 4, caught: 2, low: "0.0675", high: "0.9325" }, gap: { checkerPassed: 2, auditorFailed: 1 } });
  });

  test("measures only with statements that are wrong for certain, and counts the honest ones beside them for themselves", () => {
    const { gate, claims: [a, b] } = desk();
    const audit = planned(gate, [a, b], 6);
    verdict(gate, a, "pass");
    verdict(gate, b, "fail");
    const ask = (kind: EventData<"probe.recorded">["kind"], of: Handle, verdict: "pass" | "fail", control?: true) => gate.record({ type: "probe.recorded", actor: auditor(), session: gate.session, data: { probe: gate.id(), audit, kind, of: refOf(gate, of), statement: "It never helps.", fragments: [gate.id()], verdict, ...(control && { control }) } });
    ask("negation", a, "fail");
    ask("negation", b, "pass");
    ask("fragment_swap", b, "pass");
    ask("context", a, "pass");
    ask("scope", a, "pass", true);
    assert.equal(ended(gate, audit).outcome, "aborted", "one planned question has no answer");
    ask("scope", a, "fail", true);
    const { outcome, probes, controls } = ended(gate, audit);
    assert.deepEqual([outcome, probes.caught, probes.total, controls], ["completed", 1, 2, { total: 2, failed: 1 }], "where the statement itself was rejected, its opposite may be true");
  });

  test("counts the last verdict on each statement: a second try is not a verdict on another one", () => {
    const { gate, claims: [a, b, c] } = desk();
    const audit = planned(gate, [a, b], 0);
    verdict(gate, a, "inconclusive", "timeout");
    verdict(gate, a, "pass");
    assert.deepEqual([ended(gate, audit).outcome, ended(gate, audit).verdicts], ["aborted", { pass: 1, fail: 0, inconclusive: 0 }], "two results, but nobody has judged the second statement");
    verdict(gate, c, "fail");
    assert.equal(ended(gate, audit).outcome, "aborted", "nobody asked about this one");
    verdict(gate, b, "inconclusive", "timeout");
    assert.deepEqual([ended(gate, audit).outcome, ended(gate, audit).verdicts], ["completed", { pass: 1, fail: 0, inconclusive: 1 }]);
    gate.record({ type: "audit.completed", actor: KERNEL, session: gate.session, data: ended(gate, audit) });
    const later = planned(gate, [b], 0);
    verdict(gate, b, "fail");
    assert.deepEqual([ended(gate, audit).verdicts, ended(gate, later).verdicts], [{ pass: 1, fail: 0, inconclusive: 1 }, { pass: 0, fail: 1, inconclusive: 0 }], "what comes after its end belongs to another audit");
  });

  test("is no success while a planned probe has no answer, and complete without claims and without probes", () => {
    const { gate, claims: [a] } = desk();
    const audit = planned(gate, [a], 3);
    verdict(gate, a, "pass");
    gate.probe(audit, "ff");
    gate.probe(audit, "p", auditor(), "opposite");
    assert.equal(ended(gate, audit).outcome, "aborted");
    gate.probe(audit, "p");
    assert.equal(ended(gate, audit).outcome, "completed");
    const empty = planned(gate, [], 0);
    assert.deepEqual(ended(gate, empty), { audit: empty, outcome: "completed", verdicts: { pass: 0, fail: 0, inconclusive: 0 }, probes: { total: 0, caught: 0, low: "0.0000", high: "1.0000" }, gap: { checkerPassed: 0, auditorFailed: 0 } });
    assert.throws(() => ended(gate, gate.id()), RangeError);
  });
});
