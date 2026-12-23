// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ClaimKind } from "@keraia/schema";
import { type LabelInput, type Outcome, REQUIRED_CHECKS, type SourceInput, label, requiredSourceChecks } from "../../src/document/label.ts";

const KINDS: ClaimKind[] = ["quote", "paraphrase", "absence", "inference", "authorial"];
const PASS: Outcome = { verdict: "pass" };
const article: SourceInput = { access: "full_text", web: false, registry: false, checks: { "D-ID": PASS, "D-SNAPSHOT-ID": PASS, "D-RETRACT": PASS }, overrides: [] };
const good = (kind: ClaimKind, change: Partial<LabelInput> = {}): LabelInput => ({
  kind, retracted: false, checks: Object.fromEntries(REQUIRED_CHECKS[kind].map((code) => [code, PASS])),
  sources: kind === "quote" || kind === "paraphrase" ? [article] : [], premises: kind === "inference" ? ["verified"] : [], decision: null, auditor: "required", auditorVerdict: null, allowAbstract: false, ...change,
});
const short = (input: LabelInput) => {
  const { label: name, by, reason } = label(input);
  return [name, by, reason].filter((part) => part !== undefined).join(" ");
};

test("the table of required checks", () => {
  const text = ["D-GLYPH", "D-KIND", "D-LINT-CITE", "D-LINT-QUOTE"];
  const bound = [...text, "D-HANDLE", "D-NUM", "D-READ-ORDER"].sort();
  const evidence = [...bound, "D-ANCHOR", "D-EVIDENCE-SECTION", "D-MOVE", "D-QUOTE-LEN"].sort();
  assert.deepEqual(Object.fromEntries(KINDS.map((kind) => [kind, [...REQUIRED_CHECKS[kind]].sort()])), {
    quote: evidence, paraphrase: evidence, absence: bound, inference: bound, authorial: [...text, "D-NUM-AUTHORIAL"].sort(),
  });
  assert.deepEqual(requiredSourceChecks(article), ["D-ID", "D-RETRACT", "D-SNAPSHOT-ID"]);
  assert.deepEqual(requiredSourceChecks({ ...article, registry: true }), ["D-ID", "D-RETRACT"], "a registry record is its own identity");
  assert.deepEqual(requiredSourceChecks({ ...article, web: true }), ["D-WEB-ID"]);
});

describe("each branch of spec 6.8", () => {
  const cases: [name: string, input: LabelInput, expected: string][] = [
    ["a quotation", good("quote"), "verified D"],
    ["an absence", good("absence"), "verified D"],
    ["an authorial statement", good("authorial"), "authorial"],
    ["an authorial statement with digits stays authorial", good("authorial", { checks: { ...good("authorial").checks, "D-NUM-AUTHORIAL": { verdict: "fail", reason: "digits_present" } } }), "authorial"],
    ["a paraphrase without an audit", good("paraphrase"), "pending"],
    ["a paraphrase, no auditor configured", good("paraphrase", { auditor: "none" }), "unverified"],
    ["a paraphrase the auditor supports", good("paraphrase", { auditorVerdict: PASS }), "verified M"],
    ["a paraphrase the auditor rejects", good("paraphrase", { auditorVerdict: { verdict: "fail", reason: "not_supported" } }), "rejected M not_supported"],
    ["a paraphrase the auditor cannot judge", good("paraphrase", { auditorVerdict: { verdict: "inconclusive", reason: "cannot_determine" } }), "unverified cannot_determine"],
    ["a signed paraphrase", good("paraphrase", { decision: "sign", auditorVerdict: { verdict: "fail", reason: "not_supported" } }), "verified H"],
    ["a paraphrase of a registry record, even signed", good("paraphrase", { decision: "sign", sources: [{ ...article, access: "metadata" }] }), "unverified metadata_only"],
    ["a paraphrase of an abstract", good("paraphrase", { decision: "sign", sources: [{ ...article, access: "abstract" }] }), "unverified abstract_only"],
    ["a paraphrase of an abstract, allowed", good("paraphrase", { decision: "sign", allowAbstract: true, sources: [{ ...article, access: "abstract" }] }), "verified H"],
    ["the weakest source decides", good("paraphrase", { auditorVerdict: PASS, sources: [article, { ...article, access: "metadata" }] }), "unverified metadata_only"],
    ["accepted by name", good("paraphrase", { auditor: "none", decision: "accept_unverified" }), "accepted_unverified"],
    ["accepting does not lift a rejection", good("paraphrase", { auditorVerdict: { verdict: "fail", reason: "not_supported" }, decision: "accept_unverified" }), "rejected M not_supported"],
    ["rejected by a person", good("quote", { decision: "reject" }), "rejected H"],
    ["a signed inference", good("inference", { decision: "sign" }), "verified H"],
    ["an unsigned inference", good("inference"), "unverified"],
    ["a signed inference from an unverified premise", good("inference", { decision: "sign", premises: ["verified", "unverified"] }), "unverified premise_unverified"],
    ["a signed inference from an accepted premise", good("inference", { decision: "sign", premises: ["accepted_unverified"] }), "unverified premise_unverified"],
    ["a signed inference from an authorial premise", good("inference", { decision: "sign", premises: ["authorial"] }), "unverified premise_unverified"],
    ["an inference from a rejected premise", good("inference", { decision: "sign", premises: ["verified", "rejected"] }), "rejected D premise_rejected"],
    ["an inference from a retracted premise", good("inference", { decision: "sign", premises: ["retracted"] }), "rejected D inactive_premise"],
    ["an inference from a premise changed after it", good("inference", { decision: "sign", premises: ["revised"] }), "rejected D premise_revised"],
    ["an inference from a pending premise", good("inference", { decision: "sign", premises: ["pending"] }), "pending"],
    ["an inference without premises", good("inference", { decision: "sign", premises: [] }), "pending"],
    ["a retracted source", good("quote", { sources: [{ ...article, checks: { ...article.checks, "D-RETRACT": { verdict: "fail", reason: "retracted" } } }] }), "rejected D retracted"],
    ["an unresolved identity", good("quote", { sources: [{ ...article, checks: { ...article.checks, "D-ID": { verdict: "inconclusive", reason: "no_independent_record" } } }] }), "unverified no_independent_record"],
    ["an unresolved identity does not become verified by a signature", good("paraphrase", { decision: "sign", sources: [{ ...article, checks: { ...article.checks, "D-ID": { verdict: "inconclusive", reason: "offline" } } }] }), "unverified offline"],
    ["an override lifts exactly one check", good("quote", { sources: [{ ...article, checks: { ...article.checks, "D-RETRACT": { verdict: "fail", reason: "retracted" } }, overrides: ["D-RETRACT"] }] }), "verified D"],
    ["another failure stays", good("quote", { sources: [{ ...article, checks: { ...article.checks, "D-ID": { verdict: "fail", reason: "title_mismatch" } }, overrides: ["D-RETRACT"] }] }), "rejected D title_mismatch"],
    ["an override of a check that never ran lifts nothing", good("quote", { sources: [{ ...article, checks: { "D-ID": PASS, "D-SNAPSHOT-ID": PASS }, overrides: ["D-RETRACT"] }] }), "pending"],
    ["a quotation without a source record", good("quote", { sources: [] }), "pending"],
    ["a signed paraphrase without a source record", good("paraphrase", { decision: "sign", sources: [] }), "pending"],
    ["a web page", good("quote", { sources: [{ access: "full_text", web: true, registry: false, checks: { "D-WEB-ID": PASS }, overrides: [] }] }), "verified D"],
    ["retracted", good("quote", { retracted: true }), "none"],
  ];
  for (const [name, input, expected] of cases) test(`${name}: ${expected}`, () => assert.equal(short(input), expected));

  test("a failed binding check rejects, and no decision of a person changes that", () => {
    for (const kind of KINDS) {
      // Every required check is binding but the one that only asks a person to sign numbers.
      for (const code of REQUIRED_CHECKS[kind].filter((code) => code !== "D-NUM-AUTHORIAL")) {
        for (const decision of [null, "sign", "accept_unverified"] as const) assert.equal(short(good(kind, { decision, auditorVerdict: PASS, checks: { ...good(kind).checks, [code]: { verdict: "fail", reason: "number_missing" } } })), "rejected D number_missing", `${kind} ${code}`);
      }
    }
  });

  test("every missing required check leaves the claim pending and is named", () => {
    for (const kind of KINDS) {
      for (const code of REQUIRED_CHECKS[kind]) {
        const checks = { ...good(kind).checks };
        delete checks[code];
        const found = label(good(kind, { checks, decision: "sign", auditorVerdict: PASS }));
        assert.deepEqual([found.label, found.missing], ["pending", [code]], `${kind} ${code}`);
      }
    }
    for (const code of requiredSourceChecks(article)) {
      const checks = { ...article.checks };
      delete checks[code];
      assert.deepEqual(label(good("quote", { sources: [{ ...article, checks }] })).missing, [code]);
    }
  });
});

test("exhaustive: over all abstract states no claim is verified without everything it needs", { timeout: 60_000 }, () => {
  const outcomes: (Outcome | null)[] = [PASS, { verdict: "fail", reason: "retracted" }, { verdict: "inconclusive", reason: "offline" }, null];
  const decisions = [null, "sign", "reject", "accept_unverified"] as const;
  const premises = ["verified", "rejected", "unverified", "accepted_unverified", "authorial", "pending", "retracted", "revised"] as const;
  const seen = new Set<string>();
  let states = 0;
  for (const kind of KINDS) for (const binding of outcomes) for (const flag of outcomes) for (const source of outcomes) for (const access of ["full_text", "abstract", "metadata"] as const) for (const overridden of [true, false])
    for (const decision of decisions) for (const auditorVerdict of outcomes) for (const auditor of ["required", "none"] as const) for (const allowAbstract of [true, false]) for (const premise of premises) {
      const base = good(kind, { decision, auditorVerdict, auditor, allowAbstract });
      const checks = { ...base.checks };
      if (binding) checks["D-NUM"] = checks["D-LINT-CITE"] = binding;
      else delete checks["D-LINT-CITE"];
      if (kind === "authorial") { delete checks["D-NUM"]; if (flag) checks["D-NUM-AUTHORIAL"] = flag; else delete checks["D-NUM-AUTHORIAL"]; }
      const sources = base.sources.map((item): SourceInput => ({ ...item, access, overrides: overridden ? ["D-RETRACT"] : [], checks: { ...item.checks, ...(source ? { "D-RETRACT": source } : { "D-RETRACT": undefined }) } }));
      const result = label({ ...base, checks, sources, premises: kind === "inference" ? ["verified", premise] : [] });
      states++;
      seen.add(`${kind} ${result.label}`);
      const bound = binding?.verdict === "pass";
      const sourced = sources.length === 0 || source?.verdict === "pass" || (overridden && source !== null);
      if (result.label === "verified") {
        assert.ok(bound && sourced);
        if (kind === "paraphrase") {
          assert.notEqual(access, "metadata");
          assert.ok(access === "full_text" || allowAbstract);
          assert.ok(decision === "sign" || auditorVerdict?.verdict === "pass");
          if (decision === "sign") assert.equal(result.by, "H");
        }
        if (kind === "inference") assert.ok(decision === "sign" && premise === "verified");
        assert.notEqual(kind, "authorial");
      }
      if (result.label === "accepted_unverified") assert.ok(decision === "accept_unverified" && binding !== null && binding.verdict !== "fail");
      if (binding?.verdict === "fail" || decision === "reject") assert.equal(result.label, "rejected");
      if (binding === null) assert.ok(result.label === "pending" || result.label === "rejected");
      if (result.label === "rejected") assert.ok(result.by, "a rejection names its class");
    }
  // The function is not vacuous: every label a kind can have is reached.
  assert.deepEqual([...seen].sort(), [
    "absence accepted_unverified", "absence pending", "absence rejected", "absence unverified", "absence verified", "authorial accepted_unverified", "authorial authorial", "authorial pending", "authorial rejected", "authorial unverified",
    "inference accepted_unverified", "inference pending", "inference rejected", "inference unverified", "inference verified", "paraphrase accepted_unverified", "paraphrase pending", "paraphrase rejected", "paraphrase unverified", "paraphrase verified",
    "quote accepted_unverified", "quote pending", "quote rejected", "quote unverified", "quote verified",
  ].filter((entry) => !["authorial accepted_unverified", "authorial unverified"].includes(entry)).sort());
  assert.ok(states > 200_000, String(states));
});

/**
 * The label as spec 6.8 and the decisions of the plan tell it, written from their text and not from the code: first what
 * rejects, then what is missing, then the branch of the kind. An audit is missing only where it could decide something.
 */
function told({ kind, retracted, checks, sources, premises, decision, auditor, auditorVerdict, allowAbstract }: LabelInput): { label: string; by?: string; missing?: string[] } {
  if (retracted) return { label: "none" };
  const own = REQUIRED_CHECKS[kind].filter((code) => code !== "D-NUM-AUTHORIAL").map((code) => ({ code: code as string, verdict: checks[code]?.verdict }));
  const ofSources = sources.flatMap((source) => requiredSourceChecks(source).map((code) => ({ code: code as string, verdict: source.checks[code] && source.overrides.includes(code) ? "pass" : source.checks[code]?.verdict })));
  const has = (verdict: string, list = [...own, ...ofSources]) => list.some((check) => check.verdict === verdict);
  if (has("fail", own)) return { label: "rejected", by: "D" };
  if (decision === "reject") return { label: "rejected", by: "H" };
  if (has("fail", ofSources) || premises.some((premise) => premise === "rejected" || premise === "retracted" || premise === "revised")) return { label: "rejected", by: "D" };

  const read = sources.some(({ access }) => access === "metadata") ? false : allowAbstract || sources.every(({ access }) => access === "full_text");
  const open = has("inconclusive");
  const audited = kind === "paraphrase" && !open && read && decision !== "sign";
  if (audited && auditorVerdict?.verdict === "fail") return { label: "rejected", by: "M" };

  const missing = [...own, ...ofSources].filter(({ verdict }) => verdict === undefined).map(({ code }) => code);
  if (kind === "authorial" && !checks["D-NUM-AUTHORIAL"]) missing.push("D-NUM-AUTHORIAL");
  if (kind === "inference" && (premises.length === 0 || premises.includes("pending"))) missing.push("premise");
  if ((kind === "quote" || kind === "paraphrase") && sources.length === 0) missing.push("D-ID");
  if (audited && !auditorVerdict && auditor === "required") missing.push("M-SUPPORT-AUDIT");
  if (missing.length > 0) return { label: "pending", missing: missing.sort() };

  if (kind === "authorial") return { label: "authorial" };
  if (!open && (kind === "quote" || kind === "absence")) return { label: "verified", by: "D" };
  if (!open && decision === "sign" && (kind === "inference" ? premises.every((premise) => premise === "verified") : read)) return { label: "verified", by: "H" };
  if (audited && auditorVerdict?.verdict === "pass") return { label: "verified", by: "M" };
  return { label: decision === "accept_unverified" ? "accepted_unverified" : "unverified" };
}

test("exhaustive: the label is the one spec 6.8 tells, for every state of a claim with up to two sources or premises", { timeout: 60_000 }, () => {
  const states = (fail: Outcome["reason"], open: Outcome["reason"]): (Outcome | undefined)[] => [PASS, { verdict: "fail", reason: fail! }, { verdict: "inconclusive", reason: open! }, undefined];
  const web = (check: Outcome | undefined, overrides: SourceInput["overrides"] = []): SourceInput => ({ access: "full_text", web: true, registry: false, checks: { "D-WEB-ID": check }, overrides });
  const others: SourceInput[][] = [[], [article], [{ ...article, access: "metadata", registry: true, checks: { "D-ID": PASS, "D-RETRACT": PASS } }], ...states("not_found", "no_tls").map((state) => [web(state)]), [web({ verdict: "fail", reason: "not_found" }, ["D-WEB-ID"])]];
  const firsts: SourceInput[] = [];
  for (const id of states("title_mismatch", "ambiguous_match")) for (const retraction of states("retracted", "offline")) for (const access of ["full_text", "abstract", "metadata"] as const) for (const overrides of [[], ["D-ID"], ["D-RETRACT"]] as const) firsts.push({ ...article, access, overrides, checks: { "D-SNAPSHOT-ID": PASS, "D-ID": id, "D-RETRACT": retraction } });
  const all = [[], ...firsts.flatMap((first) => others.map((rest) => [first, ...rest]))];
  const premises = ["verified", "rejected", "unverified", "accepted_unverified", "authorial", "pending", "retracted", "revised"] as const;
  const seen = new Map<string, number>();
  const compare = (input: LabelInput) => {
    const result = label(input);
    const { label: name, by, reason, missing } = result;
    if (Object.values(result).includes(undefined)) assert.fail(`an empty key for ${JSON.stringify(input)}`);
    const found = { label: name as string, ...(by && { by }), ...(missing && { missing: [...missing].sort() }) };
    const right = told(input);
    if (found.label !== right.label || found.by !== right.by || found.missing?.join() !== right.missing?.join()) assert.deepEqual(found, right, JSON.stringify(input));
    // The reason is one that somebody gave, never a leftover.
    const given = [...Object.values(input.checks), ...input.sources.flatMap(({ checks }) => Object.values(checks)), input.auditorVerdict].map((outcome) => outcome?.reason);
    if (reason && !given.includes(reason) && !/^(?:premise_|inactive_premise|metadata_only|abstract_only)/.test(reason)) assert.fail(`${reason} for ${JSON.stringify(input)}`);
    seen.set(`${input.kind} ${name}`, (seen.get(`${input.kind} ${name}`) ?? 0) + 1);
  };
  // Every check of the claim itself, alone and next to a failure of another.
  for (const kind of KINDS) for (const code of REQUIRED_CHECKS[kind]) for (const other of REQUIRED_CHECKS[kind]) for (const one of states("not_a_number", "offline")) for (const two of states("number_missing", "text_unavailable")) for (const decision of [null, "sign", "reject", "accept_unverified"] as const) {
    const checks = { ...good(kind).checks, [code]: one, [other]: two };
    compare(good(kind, { decision, auditorVerdict: PASS, checks: Object.fromEntries(Object.entries(checks).filter(([, outcome]) => outcome)) }));
  }
  for (const kind of KINDS) for (const state of states("number_missing", "text_unavailable")) for (const digits of kind === "authorial" ? states("digits_present", "offline") : [undefined]) for (const decision of [null, "sign", "reject", "accept_unverified"] as const) {
    const checks: LabelInput["checks"] = { ...good(kind).checks };
    const code = kind === "authorial" ? "D-GLYPH" : "D-NUM";
    if (state) checks[code] = state; else delete checks[code];
    if (digits) checks["D-NUM-AUTHORIAL"] = digits; else if (kind === "authorial") delete checks["D-NUM-AUTHORIAL"];
    const base = good(kind, { decision, checks });
    for (const retracted of [false, true]) compare({ ...base, retracted });
    if (kind === "inference") for (const one of premises) for (const other of [...premises, null]) compare({ ...base, premises: other ? [one, other] : [one] });
    if (kind === "quote") for (const sources of all) compare({ ...base, sources });
    if (kind === "paraphrase") for (const sources of all) for (const auditorVerdict of states("not_supported", "cannot_determine")) for (const auditor of ["required", "none"] as const) for (const allowAbstract of [true, false]) compare({ ...base, sources, auditorVerdict: auditorVerdict ?? null, auditor, allowAbstract });
  }
  assert.ok([...seen.values()].reduce((sum, n) => sum + n) > 300_000);
  assert.equal(seen.size, 28, [...seen.keys()].sort().join(", "));
});

test("a rejection is final: no result that arrives later turns it into anything better", () => {
  const bad: Outcome = { verdict: "fail", reason: "number_missing" };
  for (const kind of KINDS) {
    const known: LabelInput = good(kind, { checks: { "D-GLYPH": bad }, sources: kind === "quote" || kind === "paraphrase" ? [{ ...article, checks: {} }] : [] });
    assert.equal(label(known).label, "rejected", `${kind}: shown as rejected at once, not as pending`);
    assert.equal(label({ ...good(kind), checks: { ...good(kind).checks, "D-GLYPH": bad } }).label, "rejected");
  }
});
