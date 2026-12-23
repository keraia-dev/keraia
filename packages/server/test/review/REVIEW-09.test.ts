// SPDX-License-Identifier: AGPL-3.0-only

// Mutation: `judge` records whatever the action list does not have. Then a signature under a paraphrase of metadata is
// answered with 200 and the claim stays `unverified`.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Handle } from "@keraia/schema";
import { ANCHOR, DENSE, Desk, LONG, type Room, TEXT, answerTo, asked, audit, labelOf, ledgerOf, open } from "./support.ts";

const KINDS = ["sign", "accept_unverified", "reject", "request_revision", "retract"] as const;
/** The label that each decision wants. The others leave the label to the checks. */
const WANTED: Partial<Record<(typeof KINDS)[number], (label: string, kind: string) => boolean>> = {
  sign: (label, kind) => label === (kind === "authorial" ? "authorial" : kind === "absence" ? "verified D" : "verified H"),
  accept_unverified: (label) => label === "accepted_unverified H" || label === "accepted_unverified",
  reject: (label) => label.startsWith("rejected"),
};

/** A claim in every state a label can come from, by a name for it. */
function table(): { desk: Desk; claims: Map<string, Handle> } {
  const desk = new Desk({ auditor: true });
  const [full] = desk.paper({ text: TEXT, section: "results" });
  const [abstract] = desk.paper({ id: "doi:10.1000/abstract", text: "The retriever is better than the system it was compared with, as the authors say here.", origin: "registry:abstract" });
  const [offline] = desk.paper({ id: "doi:10.1000/offline", text: "The method was tried in three languages, and it worked in each of them without a change.", checks: { "D-RETRACT": "offline" } });
  const [withdrawn] = desk.paper({ id: "doi:10.1000/withdrawn", text: "The method was tried in many more languages, and it worked in nearly all of them.", checks: { "D-RETRACT": "retracted" } });
  const claims = new Map<string, Handle>();
  const add = (name: string, line: string) => claims.set(name, desk.line(line).handle!);
  add("passed", `It is better [[${full}]].`);
  add("failed", `It is much better [[${full}]].`);
  add("undecided", `It is a little better [[${full}]].`);
  add("waiting", `It may be better [[${full}]].`);
  desk.startAudit();
  for (const [name, verdict] of [["passed", "pass"], ["failed", "fail"], ["undecided", "inconclusive"]] as const) desk.verdict(claims.get(name)!, "M-SUPPORT-AUDIT", verdict);
  desk.endAudit();
  add("quoted", `{q} [[${full} "${ANCHOR}"]]`);
  add("not in the source", `It wins by 77% [[${full}]].`);
  add("abstract only", `It is better, says the abstract [[${abstract}]].`);
  add("offline", `{q} [[${offline} "The method was tried in three" … "without a change."]]`);
  add("withdrawn", `{q} [[${withdrawn} "The method was tried in many" … "nearly all of them."]]`);
  add("concluded", `{i ${claims.get("passed")}} So it is worth a try.`);
  add("concluded from a rejected one", `{i ${claims.get("failed")}} So it is worth every effort.`);
  add("concluded from a waiting one", `{i ${claims.get("waiting")}} So it may be worth a try.`);
  add("own words", "We leave this question open.");
  add("own number", "We looked at 12 systems.");
  add("nothing found", `{n ${desk.search("retrieval for chemistry")}} a study on chemistry exams`);
  return { desk, claims };
}

test("REVIEW-09 for every state of a label and every decision: either the label follows and stays, or the answer is a refusal and nothing is recorded", LONG, async () => {
  const names = [...table().claims.keys()];
  const taken: string[] = [];
  for (const kind of KINDS) {
    const { desk, claims } = table();
    const ids = new Map([...claims].map(([name, handle]) => [name, desk.view.claim(handle)!.id]));
    const room = await open(desk);
    // What a decision does to one claim must not reach the next row, so the conclusions come first.
    for (const name of names.toReversed()) {
      const claim = await room.read(ids.get(name)!);
      const head = ledgerOf(room.root).length;
      const against = claim.allowedActions.find(({ decision }) => decision === "sign")?.against;
      const answer = await room.decide(asked(claim, kind, kind === "sign" && against !== undefined ? { against, reason: "The table says so." } : {}));
      const cell = `${kind} on ${name} (${labelOf(claim)})`;
      const now = await room.read(claim.claim);
      if (answer.status === 200) {
        taken.push(`${kind}: ${name}`);
        assert.ok(claim.allowedActions.some(({ decision }) => decision === kind), `${cell} was not offered`);
        if (kind === "retract") assert.equal(now.state, "retracted", cell);
        // A premise that waits keeps the conclusion waiting. Everything else shows at once what the person decided.
        else if (!(kind === "sign" && now.label === "pending" && claim.kind === "inference")) assert.ok(WANTED[kind]?.(labelOf(now), claim.kind) ?? true, `${cell} was answered with 200, and the claim is ${labelOf(now)}`);
      } else {
        answer.refused("decision_not_allowed");
        assert.ok(!claim.allowedActions.some(({ decision }) => decision === kind), `${cell} was offered and refused`);
        assert.equal(ledgerOf(room.root).length, head, cell);
        assert.equal(labelOf(now), labelOf(claim), cell);
      }
    }
    await room.stop();
  }
  // Written down, because both sides of the table come from one function.
  assert.deepEqual(taken.filter((cell) => cell.startsWith("sign") || cell.startsWith("accept")).toSorted(), [
    "accept_unverified: abstract only", "accept_unverified: concluded", "accept_unverified: offline", "accept_unverified: undecided",
    "sign: concluded", "sign: concluded from a waiting one", "sign: failed", "sign: nothing found", "sign: own number", "sign: own words", "sign: passed", "sign: undecided", "sign: waiting",
  ]);
  for (const kind of ["reject", "request_revision", "retract"]) assert.equal(taken.filter((cell) => cell.startsWith(kind)).length, names.length, kind);
});

test("REVIEW-09 an override lifts only a check of a source that did not pass, and never one of the text", LONG, async () => {
  const { desk, claims } = table();
  const id = (name: string) => desk.view.claim(claims.get(name)!)!.id;
  const [withdrawn, quoted, wrong] = [id("withdrawn"), id("quoted"), id("not in the source")];
  const room = await open(desk);
  const head = ledgerOf(room.root).length;
  const lift = async (claim: string, check: string, source: string) => room.decide(asked(await room.read(claim), "override", { check, source, reason: "Known." }));
  (await lift(quoted, "D-RETRACT", DENSE)).refused("decision_not_allowed");
  (await lift(quoted, "D-RETRACT", "doi:10.1000/withdrawn")).refused("decision_not_allowed");
  (await lift(wrong, "D-NUM", DENSE)).refused("invalid_request");
  assert.equal(ledgerOf(room.root).length, head);
  (await room.decide(answerTo(await room.read(withdrawn), "override"))).ok();
  assert.equal(labelOf(await room.read(withdrawn)), "verified D");
  await room.stop();
});

test("REVIEW-09 a verdict that lands after an acceptance rejects the claim, keeps the acceptance in the ledger and brings the item back", LONG, async () => {
  const accept = async (room: Room, claim: string) => room.decide(answerTo(await room.read(claim), "accept_unverified"));
  const make = async () => {
    const desk = new Desk({ auditor: true });
    const [evidence] = desk.paper({ text: TEXT, section: "results" });
    const { handle } = desk.line(`It is better [[${evidence}]].`);
    const claim = desk.view.claim(handle!)!.id;
    const { session } = desk;
    const room = await open(desk);
    await room.submit(session);
    // Nobody could be reached. That is no verdict, so the next audit asks again.
    await audit(room, session, [{ claim, version: 1, verdict: "inconclusive", reason: "timeout" }]);
    return { room, claim, session };
  };
  const { room, claim, session } = await make();
  assert.deepEqual(await room.queueOf(claim), ["inconclusive"]);
  (await accept(room, claim)).ok();
  assert.equal((await room.read(claim)).label, "accepted_unverified");
  assert.deepEqual(await room.queueOf(claim), []);
  await audit(room, session, [{ claim, version: 1, verdict: "fail" }]);
  const now = await room.read(claim);
  assert.deepEqual([labelOf(now), now.decision!.decision], ["rejected M not_supported", "accept_unverified"]);
  assert.equal((await room.queueOf(claim))[0], "auditor_rejected");
  assert.equal(room.events("human.decided").length, 1);

  // The other way round: the verdict is there when the acceptance arrives.
  const late = await make();
  const seen = answerTo(await late.room.read(late.claim), "accept_unverified");
  await audit(late.room, late.session, [{ claim: late.claim, version: 1, verdict: "fail" }]);
  (await late.room.decide(seen)).refused("decision_conflict");
  (await late.room.decide(asked(await late.room.read(late.claim), "accept_unverified"))).refused("decision_not_allowed");
  assert.equal(late.room.events("human.decided").length, 0);
  await room.stop();
  await late.room.stop();
});
