// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `releaseView` cuts a list, `basisOf` leaves out the statement, or `sign` records another statement than the
// one that was shown.

import assert from "node:assert/strict";
import { test } from "node:test";
import { labelClaims } from "@keraia/kernel/document";
import type { LedgerEvent, NewEvent } from "@keraia/schema";
import { KERNEL, PERSON } from "../../../kernel/test/document/support/desk.ts";
import { honest, rejected, statementFor, verifiers } from "../audit/support.ts";
import { newId, ofProject } from "./changes.ts";
import { LONG, newDocument, open } from "./support.ts";

const WORDS = ["accuracy", "breadth", "clarity", "depth", "evidence", "fluency", "grounding", "honesty", "impact", "judgement"];
/** Sentences without a digit. */
const sentence = (n: number): string => `We come back to ${WORDS[Math.floor(n / 100) % 10]!}, ${WORDS[Math.floor(n / 10) % 10]!} and ${WORDS[n % 10]!} at the end of this part.`;

test("RELEASE-08 a statement with a thousand items is shown, covered and signed as a whole", LONG, async () => {
  const COUNT = 1_000;
  const room = await open(newDocument({
    lines: () => Array.from({ length: COUNT }, (_, n) => sentence(n)),
    more(desk) {
      const decisions = [...labelClaims(desk.view).values()].map(({ version: { claim, version, hash } }): NewEvent => ({ type: "human.decided", actor: PERSON, session: desk.session, data: { decision: "sign", claim, version, on: hash } }));
      desk.record(...decisions);
    },
  }));
  const shown = await room.ready(1);
  // The title of the section is one of them.
  assert.deepEqual([shown.statement.authorial.length, shown.statement.signed.length], [COUNT + 1, COUNT + 1]);
  assert.equal(new Set(shown.statement.authorial.map(({ claim }) => claim)).size, COUNT + 1);
  (await room.sign(shown)).ok();
  const { statement } = room.events("release.signed")[0]!.data;
  assert.deepEqual(statement.authorial, shown.statement.authorial.map(({ claim, version }) => ({ claim, version })));
  assert.equal(statement.signed.length, COUNT + 1);
  const signed = await room.show(shown.release);
  assert.deepEqual(signed.statement, shown.statement);
  assert.deepEqual(await room.verified(shown.release), []);
});

test("RELEASE-08 every kind of decision stands in the statement, once and with the person, and the signature says the same", LONG, async () => {
  const review = newDocument({ claims: 9, lines: (evidence) => [...Array.from({ length: 9 }, (_, n) => `${statementFor(n)} [[${evidence[n]!}]].`), "We now turn to 3 open questions."], policy: { human: { sample_size: 1 }, numbers: { glossary: ["R8"] } } });
  const room = await open(review, { models: verifiers({ judge: (question) => (/R[01] /.test(question.statement) ? rejected() : honest(question)) }) });
  await room.gate();
  const id = (n: number) => review.claims[n]!.id;
  // The auditor rejected the first two. A person overrules him once, and lets the other go as unverified.
  const against = room.events("check.recorded").find(({ data }) => data.code === "M-SUPPORT-AUDIT" && "claim" in data.target && data.target.claim === id(0))!.data.check;
  const claim = (await room.client.call("getClaim", { params: { claim: id(0) } })).ok();
  (await room.client.call("recordDecisions", { body: { decisions: [{ decision: "sign", claim: id(0), version: 1, basis: claim.basis, against, reason: "The table says so." }] } })).ok();
  await room.decide(id(1), "reject");
  await room.decide(id(2), "accept_unverified").catch(() => room.decide(id(2), "sign"));
  await room.decide(id(3), "sign");
  // The second paper is retracted, and a person lets one of its claims stay.
  await room.record(ofProject({ type: "check.recorded", actor: KERNEL, data: { check: newId(room), target: { source: "doi:10.1000/p1" }, code: "D-RETRACT", algorithm: "D-RETRACT@1", inputs: [], flags: [], verdict: "fail", reason: "retracted" } }));
  await room.decide(id(4), "override");
  await room.decide(id(5), "retract");
  const shown = await room.ready(4);
  const { statement } = shown;
  const ids = (list: readonly { claim: string }[]) => new Set(list.map((entry) => entry.claim));
  assert.deepEqual(statement.signedAgainstAuditor.map((entry) => [entry.claim, entry.auditor.state, entry.decision?.reason]), [[id(0), "fail", "The table says so."]]);
  assert.deepEqual(statement.overrides.map((entry) => [entry.claim, entry.decision.check, entry.decision.source]), [[id(4), "D-RETRACT", "doi:10.1000/p1"]]);
  assert.deepEqual(ids(statement.retracted), new Set([id(5)]));
  assert.ok(ids(statement.rejected).has(id(1)) && ids(statement.rejected).has(id(6)), "a rejected claim is missing");
  assert.ok(ids(statement.signed).has(id(3)));
  // The title of the section is a sentence in the name of the author, like any other. The gate asks for the signature that it needs.
  const heading = room.view((view) => [...view.claims.values()].find(({ slot }) => slot === "heading")!.id);
  assert.ok(ids(statement.authorial).has(heading));
  const asked = room.events("release.gated").flatMap(({ data }) => data.obligations).flatMap(({ code, claim }) => (code.startsWith("unsigned_") && claim ? [claim.claim] : []));
  assert.ok(asked.length > 0 && asked.every((one) => ids(statement.signed).has(one)), "something was signed without a decision");
  assert.equal(ids(statement.authorial).size, 2);
  (await room.sign(shown)).ok();
  const event = room.events("release.signed")[0]!;
  const recorded = event.data.statement;
  for (const list of ["signedAgainstAuditor", "acceptedUnverified", "rejected", "retracted", "authorial", "signed", "overrides", "acknowledged", "webSources", "glossaryTerms"] as const) assert.equal(recorded[list].length, statement[list].length, list);
  assert.equal(new Set((recorded.signed as LedgerEvent<"release.signed">["data"]["statement"]["signed"]).map(({ claim }) => claim)).size, statement.signed.length);
  assert.deepEqual((await room.show(shown.release)).statement, statement);
  assert.deepEqual(await room.verified(shown.release), []);
});

test("RELEASE-08 a number in the name of the author keeps the gate shut until a person has signed it", LONG, async () => {
  const room = await open(newDocument({ claims: 2, lines: (evidence) => [`${statementFor(0)} [[${evidence[0]!}]].`, "We now turn to 3 open questions."] }));
  const shown = await room.gate();
  const digits = shown.obligations.filter(({ code }) => code === "unsigned_digits");
  assert.deepEqual(digits.map(({ resolve }) => resolve), ["decide"]);
  assert.equal(shown.state, "blocked");
  const ready = await room.ready();
  assert.ok(ready.statement.authorial.some(({ claim, decision }) => claim === digits[0]!.claim!.claim && decision?.decision === "sign"));
});
