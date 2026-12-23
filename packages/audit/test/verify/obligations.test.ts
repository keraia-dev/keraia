// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Actor, CheckReason, EventData, Flag, Handle, Obligation } from "@keraia/schema";
import { claimObligations, labelClaims } from "../../../kernel/src/document/index.ts";
import { catchRate } from "../../../kernel/src/release/statistics.ts";
import { unsandboxedSessions, unsandboxedSources } from "../../../kernel/src/release/release.ts";
import { KERNEL, MODEL, PERSON, auditor } from "../../../kernel/test/document/support/desk.ts";
import { Gate, quoting, refOf } from "./support/gate.ts";

const model = (family: string, name = "gen-2"): Actor => ({ kind: "model", role: "generator", provider: "faux", model: name, family });

/** One statement that rests on the word of the auditor alone, and nothing else open. */
function audited(options: ConstructorParameters<typeof Gate>[0] = {}, audit: Parameters<Gate["audit"]>[1] = {}): { gate: Gate; passage: Handle; claim: Handle } {
  const gate = new Gate({ ...options, policy: { human: { sample_size: 1 }, ...options.policy } });
  const passage = gate.source();
  const claim = gate.claim(`It helps [[${passage}]].`);
  gate.audit({ [claim]: "pass" }, audit);
  return { gate, passage, claim };
}

describe("what stands between a document and its release", () => {
  test("nothing, if everything is checked, audited, read and signed", () => {
    const { gate, passage, claim } = audited();
    const quote = gate.claim(quoting(passage));
    gate.decide(gate.claim("We looked at three systems."), "sign");
    gate.decide(gate.claim(`{i ${quote}} So it is worth a try.`), "sign");
    gate.draw();
    assert.deepEqual(gate.open, [{ code: "sample_unreviewed", claim: refOf(gate, claim) }], "the sample is all that a person has not seen yet");
    gate.decide(claim, "sign");
    assert.deepEqual(gate.open, []);
  });

  test("what the statements themselves need, as the document counts it", () => {
    const gate = new Gate();
    const passage = gate.source();
    const quote = gate.claim(quoting(passage));
    for (const line of [`{i ${quote}} So it is worth a try.`, "We ran 12 tests.", `It helps [[${passage}]].`]) gate.claim(line);
    const own = claimObligations(gate.view, labelClaims(gate.view).values());
    assert.deepEqual(own.map(({ code }) => code), ["unsigned_inference", "unsigned_digits", "pending_check"]);
    assert.deepEqual(gate.open.slice(0, own.length), own);
  });

  test("a document without a statement is no release, whatever its titles say", () => {
    const gate = new Gate();
    assert.deepEqual(gate.open, [{ code: "document_empty" }], "nothing was written yet");
    const claims = ["We looked at this.", "We looked at that."].map((line) => gate.claim(line)) as [Handle, Handle];
    assert.deepEqual(gate.codes, ["unsigned_authorial", "unsigned_authorial"], "what is written and waits for a person is no empty document");
    gate.decide(claims[0], "reject");
    gate.decide(claims[1], "sign");
    assert.deepEqual(gate.open, []);
    gate.decide(claims[1], "retract");
    assert.deepEqual(gate.open, [{ code: "document_empty" }]);
    gate.accept({ code: "document_empty" });
    assert.deepEqual(gate.open, [{ code: "document_empty" }]);
  });

  test("statements that were rejected or taken out hold nothing back, whatever is wrong with their sources", () => {
    const { gate, claim } = audited();
    gate.decide(claim, "sign");
    const doubtful = gate.source("doi:10.1000/doubt", { checks: { "D-RETRACT": "registry_unavailable" }, hidden: true });
    for (const decision of ["reject", "retract"] as const) gate.decide(gate.claim(`It ${decision}s [[${doubtful}]].`), decision);
    assert.deepEqual(gate.open, []);
  });
});

describe("the auditor", () => {
  const missing = (gate: Gate) => gate.found("audit_missing");

  test("has to have judged every paraphrase as it stands, also one that a person has signed", () => {
    const { gate, passage, claim } = audited();
    assert.deepEqual(missing(gate), []);
    const signed = gate.claim(`It helps a lot [[${passage}]].`);
    gate.decide(signed, "sign");
    assert.equal(gate.label(signed), "verified H");
    assert.deepEqual(missing(gate), [{ code: "audit_missing", count: 1 }]);
    gate.revise(claim, `It helps a little [[${passage}]].`);
    assert.deepEqual(missing(gate), [{ code: "audit_missing", count: 2 }], "the verdict was about other words");
    gate.audit({ [claim]: "pass", [signed]: "fail" });
    assert.deepEqual(missing(gate), []);
  });

  test("has judged nothing if the audit was cut off, or if only the technique failed", () => {
    for (const [verdict, outcome, reason, count] of [["pass", "aborted", undefined, 1], ["pass", "completed", undefined, 0], ["inconclusive", "completed", "timeout", 1], ["inconclusive", "completed", "cannot_determine", 0], ["fail", "aborted", undefined, 0]] as const) {
      const gate = new Gate();
      const claim = gate.claim(`It helps [[${gate.source()}]].`);
      gate.startAudit();
      gate.verdict(claim, "M-SUPPORT-AUDIT", verdict, auditor(), reason ? { reason } : {});
      gate.endAudit(outcome);
      assert.deepEqual(missing(gate), count ? [{ code: "audit_missing", count }] : [], `${verdict} ${reason} ${outcome}`);
    }
  });

  test("has to be the one in office, and nobody waits for one that was not configured", () => {
    const { gate } = audited();
    gate.continue("judge-2");
    assert.deepEqual(missing(gate), [{ code: "audit_missing", count: 1 }]);
    gate.continue(null);
    assert.deepEqual(gate.codes, ["unverified_claim"], "without an auditor it takes a person");
  });

  test("is not asked where too little of the source was read, so a release does not wait for it", () => {
    const gate = new Gate();
    const claim = gate.claim(`It helps [[${gate.source("doi:10.1000/short", { origin: "registry:abstract" })}]].`);
    gate.decide(claim, "accept_unverified");
    assert.equal(gate.label(claim), "accepted_unverified");
    assert.deepEqual(gate.open, []);
    const open = new Gate({ policy: { support: { allow_abstract_support: true } } });
    open.claim(`It helps [[${open.source("doi:10.1000/short", { origin: "registry:abstract" })}]].`);
    assert.deepEqual(missing(open), [{ code: "audit_missing", count: 1 }], "this policy lets an abstract support a statement");
  });
});

describe("an auditor that notices too little", () => {
  const weak = (gate: Gate) => gate.found("weak_auditor");

  test("is weak below the limit of the policy, compared exactly, and without a single probe", () => {
    for (const [probes, limit, isWeak] of [["ffffffffpp", "0.80", false], ["fffffffppp", "0.80", true], ["", "0", true], ["pppp", "0", false], ["ffi", "0.6667", true], ["ffi", "0.6666", false], ["iiii", "0.5", true]] as const) {
      const { gate } = audited({ policy: { probes: { min_catch_rate: limit } } }, { probes });
      const caught = probes.replaceAll(/[^f]/g, "").length;
      assert.deepEqual(weak(gate), isWeak ? [{ code: "weak_auditor", probes: { caught, total: probes.length } }] : [], `${probes} at ${limit}`);
    }
  });

  test("does not matter while no statement rests on its word", () => {
    const { gate, claim } = audited({}, { probes: "pppp" });
    assert.equal(weak(gate).length, 1);
    gate.decide(claim, "sign");
    assert.deepEqual([gate.label(claim), weak(gate)], ["verified H", []]);
  });

  test("is judged by all of its completed audits together, and by the last model that answered in its name", () => {
    const { gate } = audited({}, { probes: "ppppp" });
    gate.audit({}, { probes: "fffff" });
    gate.audit({}, { probes: "pppppppppp", outcome: "aborted" });
    gate.audit({}, { probes: "pppppppppp", kind: "opposite" });
    assert.deepEqual(weak(gate), [{ code: "weak_auditor", probes: { caught: 5, total: 10 } }]);
    const { caught, total } = catchRate(gate.ledger.events, gate.view);
    assert.deepEqual(weak(gate)[0]!.probes, { caught, total }, "the few events that the gate keeps give the rate of the whole ledger");
    gate.audit({}, { probes: "ffffffffff", by: auditor("judge-1-new") });
    assert.deepEqual(catchRate(gate.ledger.events, gate.view).total, 10);
    assert.deepEqual(weak(gate), []);
  });
});

describe("an auditor of the family that wrote a statement", () => {
  const kin = (gate: Gate) => gate.found("same_family_auditor");

  test("counts by statement: agents of several vendors may write one document", () => {
    const gate = new Gate();
    const passage = gate.source();
    const [first, second, third] = [MODEL, model("faux/b"), model("faux/c")].map((actor, i) => gate.claim(`It helps in ${["speech", "text", "vision"][i]} [[${passage}]].`, actor)) as [Handle, Handle, Handle];
    gate.audit({ [first]: "pass", [second]: "pass", [third]: "pass" });
    assert.deepEqual(kin(gate), [{ code: "same_family_auditor", count: 1 }], "the auditor is of faux/b, which wrote one of three");
    gate.decide(second, "sign");
    assert.deepEqual(kin(gate), [], "a person has confirmed that one");
  });

  test("is found behind another hand as well: a correction leaves most of a sentence as it was", () => {
    const gate = new Gate();
    const passage = gate.source();
    const claim = gate.claim(`It helps in speech [[${passage}]].`, model("faux/b"));
    gate.revise(claim, `It helps in speech, too [[${passage}]].`, MODEL);
    gate.audit({ [claim]: "pass" });
    assert.deepEqual(kin(gate), [{ code: "same_family_auditor", count: 1 }]);
  });

  test("cannot be ruled out if either family is unknown; a person and a program have none", () => {
    const written = (writer: Actor, by: Actor) => { const gate = new Gate(); const claim = gate.claim(`It helps [[${gate.source()}]].`, writer); gate.audit({ [claim]: "pass" }, { by }); return kin(gate).length; };
    const judge = (family: string): Actor => ({ ...auditor(), family } as Actor);
    assert.deepEqual([written(MODEL, judge("unknown")), written(model("unknown"), auditor()), written(model("unknown"), judge("unknown"))], [1, 1, 1]);
    assert.deepEqual([written(MODEL, auditor()), written(PERSON, judge("faux/a")), written(PERSON, judge("unknown")), written(MODEL, { kind: "tool", name: "minicheck", version: "1" })], [0, 0, 0, 0]);
  });

  test("can be accepted, unless the policy forbids it", () => {
    for (const rule of ["allow_marked", "forbid"] as const) {
      const gate = new Gate({ policy: { support: { same_family_auditor: rule } } });
      const claim = gate.claim(`It helps [[${gate.source()}]].`, model("faux/b"));
      gate.audit({ [claim]: "pass" });
      gate.accept(kin(gate)[0]!);
      assert.equal(kin(gate).length, rule === "forbid" ? 1 : 0, rule);
    }
  });
});

describe("flags and sources", () => {
  const retraction = (gate: Gate, source: `doi:${string}`, reason: CheckReason | "pass", flags: Flag[] = []) => gate.checkSource(source, "D-RETRACT", reason, undefined, flags);

  test("a passage whose characters stand in another order than a person sees them is for a person, too", () => {
    const gate = new Gate({ auditor: false });
    // On a screen: "In this trial the new drug was not effective in children of any age."
    const [turned, plain] = ["In this trial the new drug was \u202eevitceffe ton\u202c in children of any age.", "In this trial the new drug was not effective in adults of any age."].map((text, i) => gate.source(`doi:10.1000/order${i}`, { text }));
    const quoted = gate.claim(`{q} [[${turned} "In this trial the new drug was" … "in children of any age."]]`);
    const other = gate.claim(`{q} [[${plain} "In this trial the new drug was not effective in adults of any age."]]`);
    assert.deepEqual([gate.label(quoted), gate.status(quoted).flags, gate.status(other).flags], ["verified D", ["glyph_fallback", "hidden_text"], []]);
    const { claim, version } = gate.view.claim(quoted)!.current;
    const obligation = { code: "flag_unresolved", claim: { claim, version }, flag: "hidden_text" } as const;
    assert.deepEqual(gate.found("flag_unresolved"), [obligation]);
    gate.accept(obligation);
    assert.deepEqual(gate.found("flag_unresolved"), []);
  });

  test("a concern, a retracted sister version and hidden text are for a person, statement by statement; other flags inform", () => {
    const { gate, claim } = audited();
    const second = gate.claim(`It helps a lot [[${gate.source("doi:10.1000/hidden", { hidden: true })}]].`);
    gate.audit({ [second]: "pass" });
    retraction(gate, "doi:10.1000/dense", "pass", ["concern", "other_version_retracted", "correction", "replaced"]);
    const flags = (): Obligation[] => gate.found("flag_unresolved");
    const of = (handle: Handle, flag: Flag): Obligation => ({ code: "flag_unresolved", claim: refOf(gate, handle), flag });
    assert.deepEqual(flags(), [of(claim, "concern"), of(claim, "other_version_retracted"), of(second, "hidden_text")]);
    gate.accept(of(claim, "concern"));
    assert.deepEqual(flags(), [of(claim, "other_version_retracted"), of(second, "hidden_text")], "no word about another flag");
  });

  test("a statement that a person keeps as unverified carries its flags into the release", () => {
    const gate = new Gate();
    const claim = gate.claim(`It helps [[${gate.source("doi:10.1000/short", { origin: "registry:abstract", hidden: true })}]].`);
    assert.deepEqual(gate.found("flag_unresolved").length, 1);
    gate.decide(claim, "accept_unverified");
    assert.deepEqual(gate.open, []);
  });

  test("a check of a source that could not decide is named once, however many statements rest on it", () => {
    const gate = new Gate();
    const passage = gate.source("doi:10.1000/doubt", { checks: { "D-ID": "ambiguous_match", "D-SNAPSHOT-ID": "title_not_in_text" } });
    const claims = [gate.claim(quoting(passage)), gate.claim(quoting(passage))];
    const undecided = () => gate.found("check_inconclusive");
    const [identity, text] = (["D-ID", "D-SNAPSHOT-ID"] as const).map((check, i): Obligation => ({ code: "check_inconclusive", source: "doi:10.1000/doubt", check, reason: (["ambiguous_match", "title_not_in_text"] as const)[i]! }));
    assert.deepEqual(undecided(), [identity, text]);
    gate.accept(identity!);
    assert.deepEqual(undecided(), [identity, text], "to accept it would change nothing: the statements stay unverified");
    for (const claim of claims) gate.override(claim, "D-ID", "doi:10.1000/doubt", "ambiguous_match");
    assert.deepEqual(undecided(), [text], "a person has lifted that result");
    for (const claim of claims) gate.decide(claim, "accept_unverified");
    assert.deepEqual(gate.open, []);
  });

  test("nobody has to look at an answer about newer versions that did not come", () => {
    const { gate, claim } = audited();
    gate.decide(claim, "sign");
    for (const reason of ["registry_unavailable", "newer_version", "published_version"] as const) { gate.checkSource("doi:10.1000/dense", "D-VERSION", reason); assert.deepEqual(gate.open, [], reason); }
  });
});

describe("a notice of retraction", () => {
  const SOURCE = "doi:10.1000/dense";
  const old: Obligation = { code: "retraction_unchecked", source: SOURCE, check: "D-RETRACT" };
  const asked = (gate: Gate, at: string, data: Pick<EventData<"check.recorded">, "verdict"> & { reason?: CheckReason } = { verdict: "pass" }) =>
    gate.record({
      type: "check.recorded", actor: KERNEL, session: gate.session,
      data: { check: gate.id(), target: { source: SOURCE }, code: "D-RETRACT", algorithm: "D-RETRACT@1", inputs: [], flags: [], ...data, responses: [{ registry: "crossref", fetch: { method: "GET", url: "https://api.crossref.org/works/10.1000%2Fdense", at, redirects: [], cached: true, status: 404, sha256: `sha256:${"0".repeat(64)}`, bytes: 0, outcome: "not_found" } }] } as EventData<"check.recorded">,
    });

  test("is asked for anew if the last answer is older than a day at the time of the gate", () => {
    const { gate } = audited();
    const unasked = (hours: number) => gate.found("retraction_unchecked", gate.input(hours));
    assert.deepEqual([unasked(0), unasked(23.9), unasked(24.1), unasked(-24.1)], [[], [], [old], [old]], "a date in the future proves nothing either");
  });

  test("is as old as the oldest answer behind it: a cached one keeps its age", () => {
    const { gate } = audited();
    asked(gate, "2026-11-05T08:00:00.000Z");
    assert.deepEqual(gate.found("retraction_unchecked"), [], "there is still the answer of today, on which the source was registered");
    const later = new Gate({ policy: { human: { sample_size: 1 } } });
    later.claim(`It helps [[${later.source(SOURCE, { checks: { "D-RETRACT": null } })}]].`);
    assert.deepEqual(later.found("retraction_unchecked"), [old]);
    asked(later, "2026-11-05T08:00:00.000Z");
    assert.deepEqual(later.found("retraction_unchecked"), [old], "recorded a moment ago, and four weeks old");
    asked(later, "2026-12-03T08:00:00.000Z");
    assert.deepEqual(later.found("retraction_unchecked"), []);
  });

  test("counts only for the names the work had when it was asked for", () => {
    const { gate } = audited();
    const { data } = gate.last("source.registered");
    const register = (aliases: string[]) => gate.record({ type: "source.registered", actor: KERNEL, session: gate.session, data: { ...data, aliases } } as Parameters<Gate["record"]>[0]);
    const again = () => { gate.checkSource(SOURCE, "D-RETRACT", "pass"); assert.deepEqual(gate.found("retraction_unchecked"), []); };
    register([...data.aliases]);
    assert.deepEqual(gate.found("retraction_unchecked"), [], "no name is new");
    register([...data.aliases, "arxiv:1901.00001"]);
    assert.deepEqual(gate.found("retraction_unchecked"), [old], "nobody has asked about the preprint");
    again();
    gate.record({ type: "source.merged", actor: KERNEL, session: gate.session, data: { from: "doi:10.1000/sparse", into: SOURCE, reason: "duplicate", responses: [] } } as Parameters<Gate["record"]>[0]);
    assert.deepEqual(gate.found("retraction_unchecked"), [old], "nor about the other work that is this one");
    again();
  });

  test("that a registry kept to itself can be accepted by a person, one that nobody asked for cannot", () => {
    const gate = new Gate();
    const claim = gate.claim(quoting(gate.source(SOURCE, { checks: { "D-RETRACT": "offline" } })));
    gate.decide(claim, "accept_unverified");
    const silent: Obligation = { ...old, reason: "offline" };
    assert.deepEqual(gate.open, [silent], "the statement is settled, the notice is not");
    gate.accept({ ...old, reason: "timeout" });
    gate.accept(old);
    assert.deepEqual(gate.open, [silent]);
    gate.accept(silent);
    assert.deepEqual(gate.open, []);
    assert.deepEqual(releaseLater(gate), [old]);
    gate.accept(old);
    assert.deepEqual(releaseLater(gate), [old]);
  });
  const releaseLater = (gate: Gate) => gate.found("retraction_unchecked", gate.input(25));

  test("that says something is no silence: then the statements are judged by it", () => {
    for (const reason of ["registries_disagree", "no_identifier", "unrecognized_notice", "retracted"] as const) {
      const gate = new Gate();
      gate.decide(gate.claim("We looked at three systems."), "sign");
      gate.claim(quoting(gate.source(SOURCE, { checks: { "D-RETRACT": reason } })));
      assert.deepEqual(gate.codes, reason === "retracted" ? [] : ["unverified_claim", "check_inconclusive"], reason);
    }
  });

  test("exists only for works with a DOI or an arXiv ID, under any of their names", () => {
    const unasked = (id: Parameters<Gate["source"]>[0], aliases: Obligation["source"][] = []) => {
      const gate = new Gate();
      const passage = gate.source(id, { checks: { "D-RETRACT": null } });
      const { type, data } = gate.last("source.registered");
      gate.record({ type, actor: KERNEL, session: gate.session, data: { ...data, aliases: aliases as string[] } } as Parameters<Gate["record"]>[0]);
      gate.claim(`It helps [[${passage}]].`);
      return gate.found("retraction_unchecked").length;
    };
    assert.deepEqual([unasked("arxiv:2004.04906"), unasked("acl:2020.emnlp-main.550", ["doi:10.18653/v1/2020.emnlp-main.550"]), unasked("acl:2020.emnlp-main.550"), unasked("dblp:conf/emnlp/KarpukhinOMLWEC20")], [1, 1, 0, 0]);
    const web = new Gate();
    web.claim(`It helps [[${web.source("url:https://example.org/post", { origin: "web" })}]].`);
    assert.deepEqual(web.found("retraction_unchecked"), []);
  });
});

describe("the plan and the sandbox", () => {
  test("a plan has to be signed only if the policy says so, and by a person who saw this one", () => {
    const sign = (gate: Gate, actor = PERSON, plan = gate.last("plan.recorded").data.plan) => gate.record({ type: "human.decided", actor, session: gate.session, data: { decision: "sign_plan", plan } });
    const { gate, claim } = audited({ policy: { human: { sign_plan: true, sample_size: 1 } } });
    gate.decide(claim, "sign");
    assert.deepEqual(gate.open, [{ code: "unsigned_plan", plan: gate.last("plan.recorded").data.plan }]);
    sign(gate, PERSON, gate.id());
    assert.deepEqual(gate.codes, ["unsigned_plan"]);
    sign(gate);
    assert.deepEqual(gate.open, []);
    const { data } = gate.last("plan.recorded");
    const plan = gate.id();
    gate.record({ type: "plan.recorded", actor: MODEL, session: gate.session, data: { ...data, plan, version: 2 } }, { type: "plan.confirmed", actor: PERSON, session: gate.session, data: { plan, auto: false } });
    assert.deepEqual(gate.codes, ["unsigned_plan"], "this one is new");
  });

  test("a session without a sandbox bars every release, and nobody can accept that", () => {
    const { gate, claim } = audited();
    gate.decide(claim, "sign");
    const { data } = gate.last("session.started");
    const [open, side] = [gate.id(), gate.id()];
    const start = (session: string, parent: string, active: boolean) => gate.record({ type: "session.started", actor: KERNEL, session, data: { ...data, continues: { session: parent, seq: gate.ledger.head.seq }, sandbox: active ? data.sandbox : { active: false, kind: "none" } } });
    start(side, gate.session, false);
    assert.deepEqual([gate.open, unsandboxedSessions(gate.input())], [[], []], "that one is on another branch");
    start(open, gate.session, false);
    const last = gate.id();
    start(last, open, true);
    gate.session = last;
    const barred: Obligation = { code: "sandbox_missing", count: 1 };
    assert.deepEqual([gate.open, unsandboxedSessions(gate.input())], [[barred], [open]]);
    gate.accept(barred);
    assert.deepEqual(gate.open, [barred]);
  });

  test("RELEASE-11 a text that was read without a sandbox bars it as long as a statement rests on it, until the same text was read in one", () => {
    const { gate, claim } = audited();
    gate.decide(claim, "sign");
    const source = "doi:10.1000/bare";
    const passage = gate.source(source);
    const [{ data: stored }, { data: read }] = [gate.last("snapshot.stored"), gate.last("snapshot.extracted")];
    assert.ok(read.outcome === "ok" && read.snapshot === stored.content.sha256);
    const named = () => unsandboxedSources(gate.view, labelClaims(gate.view).values(), gate.input().of);
    const readAgain = (changes: { unsandboxed?: true; structure?: typeof read.structure }) => gate.record({ type: "snapshot.extracted", actor: KERNEL, doc: null, data: { ...read, ...changes } });
    readAgain({ unsandboxed: true });
    assert.deepEqual(gate.open, [], "nothing rests on it");
    const quote = gate.claim(quoting(passage));
    const barred: Obligation = { code: "sandbox_missing", source };
    assert.deepEqual([gate.open, named()], [[barred], [source]]);
    gate.accept(barred);
    assert.deepEqual(gate.open, [barred]);
    readAgain({ structure: { ...read.structure, sha256: read.text.sha256 } });
    assert.deepEqual(gate.open, [barred], "another reading of it vouches for nothing");
    readAgain({});
    assert.deepEqual(gate.open, []);
    readAgain({ unsandboxed: true });
    gate.decide(quote, "retract");
    assert.deepEqual([gate.open, named()], [[], []]);
  });
});

describe("what a person accepts", () => {
  test("holds for this release and this finding, and only if a person said it", () => {
    const { gate } = audited({}, { probes: "fffffffppp" });
    const weak = gate.found("weak_auditor")[0]!;
    const isOpen = () => gate.found("weak_auditor").length === 1;
    gate.accept(weak, { actor: MODEL });
    gate.accept(weak, { actor: KERNEL });
    gate.accept(weak, { release: gate.id() });
    gate.accept({ ...weak, probes: { caught: 8, total: 10 } });
    assert.ok(isOpen());
    gate.accept(weak);
    assert.ok(!isOpen());
    gate.audit({}, { probes: "pppppppppp" });
    assert.deepEqual(gate.found("weak_auditor"), [{ code: "weak_auditor", probes: { caught: 7, total: 20 } }], "7 of 10 was accepted, 7 of 20 was not");
  });

  test("covers no obligation that takes a decision, an audit or another document", () => {
    const gate = new Gate({ policy: { human: { sign_plan: true } } });
    const passage = gate.source();
    for (const line of ["We ran 12 tests.", `It helps [[${passage}]].`]) gate.claim(line);
    const before = gate.open;
    assert.deepEqual(before.map(({ code }) => code), ["unsigned_digits", "pending_check", "unsigned_plan", "audit_missing"]);
    for (const obligation of before) gate.accept(obligation);
    assert.deepEqual(gate.open, before);
  });
});
