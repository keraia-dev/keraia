// SPDX-License-Identifier: AGPL-3.0-only

// One written rule for several results of one check (EVENTS.md, "Checks"), as a table next to what the kernel makes of it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { labelClaims, recheckClaims } from "@keraia/kernel/document";
import type { SourceId } from "@keraia/schema";
import { Desk, KERNEL } from "../../../kernel/test/document/support/desk.ts";
import { LONG, paragraph, sentence, serve, statementFor } from "./support.ts";

/** All sequences of at most `length` of these. */
const sequences = <T>(values: readonly T[], length: number): T[][] => (length === 0 ? [[]] : [[], ...values.flatMap((value) => sequences(values, length - 1).map((rest) => [value, ...rest]))]);

type Said = "pass" | "fail" | "undecided" | "late" | "broken";
const RESULT = {
  pass: ["pass", undefined], fail: ["fail", "not_supported"], undecided: ["inconclusive", "cannot_determine"], late: ["inconclusive", "timeout"], broken: ["inconclusive", "malformed_output"],
} as const;
const isTechnical = (said: Said) => said === "late" || said === "broken";

/** The rule: the first verdict stays, and only a technical failure gives way. */
function rule(said: readonly Said[]): string {
  const counts = said.find((one) => !isTechnical(one)) ?? said.at(-1);
  if (counts === undefined) return "pending";
  return { pass: "verified M", fail: "rejected M not_supported", undecided: "unverified cannot_determine", late: "unverified timeout", broken: "unverified malformed_output" }[counts];
}

test("AUDIT-18 the first verdict of a verifier counts, whatever it says later, in every sequence of up to three", LONG, async () => {
  const all = sequences<Said>(["pass", "fail", "undecided", "late", "broken"], 3);
  assert.equal(all.length, 1 + 5 + 25 + 125);
  // A few documents instead of one, because every verdict looks at the whole of its document.
  for (const some of Map.groupBy(all, (said) => said.slice(0, 1).join()).values()) {
    const desk = new Desk({ auditor: true });
    const [passage] = desk.paper({ text: paragraph(0), section: "results" });
    // Each with words of its own: a verdict counts for whoever writes the same statement on the same passage.
    const lines = desk.write(some.map((_, n) => `${statementFor(0)} in round ${String.fromCharCode(97 + Math.floor(n / 26), 97 + n % 26)} [[${passage!}]].`).join("\n")).lines.slice(-some.length);
    for (const [n, said] of some.entries()) {
      for (const one of said) desk.verdict(lines[n]!.handle!, "M-SUPPORT-AUDIT", RESULT[one][0], undefined, RESULT[one][1] === undefined ? {} : { reason: RESULT[one][1] });
    }
    for (const [n, said] of some.entries()) assert.equal(desk.label(lines[n]!.handle!), rule(said), said.join(", "));
    // The same from the file, in another process as it were.
    desk.project.close();
    const server = await serve({ root: desk.project.paths.root });
    const labels = server.labels();
    for (const [n, said] of some.entries()) assert.equal(labels[lines[n]!.claim!.claim]!.replace(" M-SUPPORT-AUDIT", ""), rule(said), said.join(", "));
    await server.stop();
  }
});

type Answer = "retracted" | "clean" | "silent" | "reinstated";
/** The rule: the last answer counts, but only a reinstatement ends a retraction. */
function sourceRule(answers: readonly Answer[]): string {
  let counts: Answer | undefined;
  for (const answer of answers) if (!(counts === "retracted" && answer !== "retracted" && answer !== "reinstated")) counts = answer;
  if (counts === undefined) return "pending";
  return { retracted: "rejected D retracted", clean: "verified D", silent: "unverified registry_unavailable", reinstated: "verified D" }[counts];
}

test("AUDIT-18 a retraction stays until a registry reports its reversal, in every sequence of up to three", LONG, () => {
  const desk = new Desk();
  for (const [n, answers] of sequences<Answer>(["retracted", "clean", "silent", "reinstated"], 3).entries()) {
    const id: SourceId = `doi:10.1000/r${n}`;
    const [passage] = desk.paper({ id, text: paragraph(n), section: "results", checks: { "D-RETRACT": null } });
    const { handle } = desk.line(`{q} [[${passage!} "${sentence(n)}"]].`);
    for (const answer of answers) desk.checkSource(id, "D-RETRACT", answer === "clean" ? "pass" : answer === "silent" ? "registry_unavailable" : answer);
    assert.equal(desk.label(handle!), sourceRule(answers), answers.join(", "));
  }
  desk.project.close();
});

test("AUDIT-18 a check that can be computed again counts with the present inputs, in every sequence of up to three changes", () => {
  for (const changes of sequences<"add" | "remove">(["add", "remove"], 3)) {
    const desk = new Desk({ auditor: true });
    const [passage] = desk.paper({ text: paragraph(0), section: "results" });
    const glossary = (change: "add" | "remove") => {
      desk.record({ type: "glossary.updated", actor: { kind: "human", username: "reader" }, data: change === "add" ? { added: ["GPT-4"], removed: [] } : { added: [], removed: ["GPT-4"] } });
      recheckClaims(desk, { session: desk.session });
    };
    glossary("add");
    const { handle } = desk.line(`The retriever R0 improves recall by 20% over GPT-4 [[${passage!}]].`);
    desk.verdict(handle!, "M-SUPPORT-AUDIT", "pass");
    assert.equal(desk.label(handle!), "verified M");
    for (const change of changes) glossary(change);
    assert.equal(desk.label(handle!), changes.at(-1) === "remove" ? "rejected D number_missing" : "verified M", changes.join(", "));
    desk.project.close();
  }
});

test("AUDIT-18 a result without a session, or from somebody who is no auditor, counts for nothing", () => {
  const desk = new Desk({ auditor: true });
  const [passage] = desk.paper({ text: paragraph(0), section: "results" });
  const { handle, claim } = desk.line(`${statementFor(0)} [[${passage!}]].`);
  desk.startAudit();
  const data = { check: desk.id(), target: claim!, code: "M-SUPPORT-AUDIT" as const, algorithm: "support@1", inputs: [], flags: [], verdict: "pass" as const };
  desk.record({ type: "check.recorded", actor: { kind: "model", role: "auditor", provider: "faux", model: "judge-1", family: "faux/b" }, doc: desk.ledger.events.find(({ type }) => type === "audit.started")!.doc!, data });
  desk.record({ type: "check.recorded", actor: { kind: "model", role: "generator", provider: "faux", model: "gen-1", family: "faux/a" }, session: desk.session, data: { ...data, check: desk.id() } });
  desk.record({ type: "check.recorded", actor: KERNEL, session: desk.session, data: { ...data, check: desk.id() } });
  desk.endAudit();
  assert.equal(labelClaims(desk.view).get(claim!.claim)!.result.label, "pending");
  assert.equal(desk.label(handle!), "pending");
  desk.project.close();
});
