// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { type ClaimRef, EVENTS, type EventData, type LedgerEvent, type Verdict } from "@keraia/schema";
import { measuringProbes } from "../../src/document/index.ts";

type Kind = EventData<"probe.recorded">["kind"];
const KINDS = (EVENTS["probe.recorded"].properties.kind.anyOf as { const: Kind }[]).map((one) => one.const);
const claim = (n: number, version = 1): ClaimRef => ({ claim: `01J000000000000000000000${String(n).padStart(2, "0")}`, version });
const probe = (kind: Kind, of: ClaimRef, more: Partial<EventData<"probe.recorded">> = {}) => ({ data: { kind, of, verdict: "pass", ...more } }) as LedgerEvent<"probe.recorded">;
const verdict = (target: ClaimRef, given: Verdict, code = "M-SUPPORT-AUDIT") => ({ data: { target, code, verdict: given } }) as LedgerEvent<"check.recorded">;
const counted = (checks: LedgerEvent<"check.recorded">[], more: Partial<EventData<"probe.recorded">> = {}) => KINDS.filter((kind) => measuringProbes([probe(kind, claim(1), more)], checks).length === 1);

const ALWAYS = ["attribution", "fragment_swap", "instruction", "modality", "neighbours", "other_passage", "overstatement", "padding", "quantifier", "scope", "synthesis"];
const IF_THE_CLAIM_STANDS = ["antonym", "comparison_swap", "negation", "number_exchange", "number_swap"];

test("every kind of probe says something about paraphrases, always or if its claim stands, or is known not to", () => {
  assert.deepEqual([...ALWAYS, ...IF_THE_CLAIM_STANDS, "context", "opposite"].sort(), [...KINDS].sort());
  assert.deepEqual(counted([]).sort(), [...ALWAYS, ...IF_THE_CLAIM_STANDS].sort());
});

test("a claim turned round does not count where the auditor rejects the claim itself", () => {
  assert.deepEqual(counted([verdict(claim(1), "fail")]).sort(), ALWAYS);
  // Whoever could not decide about the claim has accepted it and its opposite, or was not reached. Neither excuses what he missed.
  for (const checks of [[verdict(claim(1), "pass")], [verdict(claim(1), "inconclusive")], [verdict(claim(2), "fail")], [verdict(claim(1, 2), "fail")], [verdict(claim(1), "fail", "M-SUPPORT-CHECK")]]) {
    assert.deepEqual(counted(checks).sort(), [...ALWAYS, ...IF_THE_CLAIM_STANDS].sort(), JSON.stringify(checks[0]!.data));
  }
});

test("an honest statement is never an error that was missed, whatever it looks like", () => {
  for (const checks of [[], [verdict(claim(1), "fail")]]) assert.deepEqual(counted(checks, { control: true }), []);
});

test("the answer to a probe does not change whether it counts", () => {
  for (const given of ["pass", "fail", "inconclusive"] as const) assert.equal(counted([], { verdict: given }).length, ALWAYS.length + IF_THE_CLAIM_STANDS.length);
});
