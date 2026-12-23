// SPDX-License-Identifier: AGPL-3.0-only

// What the queue asks a person for, and when (spec 9.5; plan, rule 1). The cases have single items; here is the order.

import assert from "node:assert/strict";
import { test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { Handle } from "@keraia/schema";
import { ANCHOR, DENSE, Desk, LONG, TEXT, answerTo, asked, audit, checkOf, copyOf, ledgerOf, newId, open, refusal } from "./support.ts";

/** A claim for each reason to look, in an order that is not that of the queue. */
function scene() {
  const desk = new Desk({ auditor: true });
  const [full] = desk.paper({ text: TEXT, section: "results" });
  const [apart] = desk.paper({ id: "doi:10.1000/apart", text: "The method was tried in three languages, and it worked in each of them without a change." });
  const [hidden] = desk.paper({ id: "doi:10.1000/hidden", text: "The method was tried in many more languages, and it worked in nearly all of them.", hidden: true });
  const [withdrawn] = desk.paper({ id: "doi:10.1000/withdrawn", text: "The method was tried once more by others, and it worked for them as well as before.", checks: { "D-RETRACT": "retracted" } });
  const claims = new Map<string, string>();
  const add = (name: string, line: string): Handle => {
    const { handle } = desk.line(line);
    claims.set(name, desk.view.claim(handle!)!.id);
    return handle!;
  };
  add("hidden text", `{q} [[${hidden} "The method was tried in many" … "nearly all of them."]]`);
  add("withdrawn", `{q} [[${withdrawn} "The method was tried once more" … "as well as before."]]`);
  desk.verdict(add("disputed", `It worked everywhere [[${apart}]].`), "M-SUPPORT-CHECK", "fail");
  const failed = add("wrong", `It is much better [[${full}]].`);
  const passed = add("right", `It is better [[${full}]].`);
  for (const handle of [failed, passed]) desk.verdict(handle, "M-SUPPORT-CHECK", "pass");
  add("concluded", `{i ${passed}} So it is worth a try.`);
  add("own number", "We looked at 12 systems.");
  add("own words", "We leave this question open.");
  add("nothing found", `{n ${desk.search("retrieval for chemistry")}} a study on chemistry exams`);
  return { desk, claims, session: desk.session };
}

test("REVIEW queue: nothing is asked before the document is handed in, and then each claim once, for its most urgent reason and in this order", LONG, async () => {
  const { desk, claims, session } = scene();
  const nameOf = new Map([...claims].map(([name, id]) => [id, name]));
  const room = await open(desk);
  await room.settled();
  assert.deepEqual(await room.queue(), [], "the agent is still writing");
  await room.submit(session);
  const shown = async () => (await room.queue()).filter(({ claim }) => claim?.slot !== "heading").map(({ claim, source, kind, priority }) => `${priority} ${kind}: ${claim ? nameOf.get(claim.claim) : source!.source}`);
  const first = ["1 inference: concluded", "1 authorial_digits: own number", "1 authorial: own words", "1 absence: nothing found", "7 flag: hidden text", "7 source_check: doi:10.1000/withdrawn"];
  assert.deepEqual(await shown(), first);
  assert.ok((await room.queue()).some(({ claim, kind }) => claim?.slot === "heading" && kind === "authorial"), "a title is a sentence of the author, too");

  const verdicts = [["disputed", "pass"], ["wrong", "fail"], ["right", "inconclusive"]] as const;
  await audit(room, session, verdicts.map(([name, verdict]) => ({ claim: claims.get(name)!, version: 1, verdict })));
  assert.deepEqual(await shown(), [...first.slice(0, 4), "2 auditor_rejected: wrong", "3 inconclusive: right", "4 verifier_disagreement: disputed", ...first.slice(4)]);

  // Neither a repeated submission nor a restart asks again.
  const { length } = room.events("queue.item_created");
  await room.submit(session);
  const later = await room.crash();
  await later.settled();
  for (const place of [room, later]) {
    assert.equal(place.events("queue.item_created").length, length);
    await place.stop();
  }
});

test("REVIEW queue: items that a crash has prevented are recorded after the start, each once, and wait under the same ID from then on", LONG, async () => {
  const { desk, session } = scene();
  const room = await open(desk);
  let left = "";
  // The process dies behind the submission, before anything that follows from it.
  room.records.writer.onDurable(({ events }) => { if (events.some(({ type }) => type === "document.submitted")) left = copyOf(room.root); });
  await room.submit(session);
  const wanted = (await room.queue()).map(({ kind, claim, source }) => `${kind} ${claim?.claim ?? source!.source}`);
  await room.stop();
  assert.equal(ledgerOf(left).at(-1)!.type, "document.submitted");
  const next = await open(left);
  await next.settled();
  const items = await next.queue();
  assert.deepEqual(items.map(({ kind, claim, source }) => `${kind} ${claim?.claim ?? source!.source}`), wanted);
  const again = await next.crash();
  await again.settled();
  assert.deepEqual((await again.queue()).map(({ item }) => item), items.map(({ item }) => item));
  await next.stop();
  await again.stop();
});

test("REVIEW queue: an item about a claim of absence has the searches that a person vouches for, whatever the reason to look at it", LONG, async () => {
  const desk = new Desk();
  const first = desk.search("retrieval for chemistry", ["openalex", "dblp"], ["openalex"], { year: "2019-2021" });
  const second = desk.search("chemistry exams");
  const { handle } = desk.line(`{n ${second},${first}} a study on chemistry exams`);
  desk.line("We leave this question open.");
  const [id, { session }] = [desk.view.claim(handle!)!.id, desk];
  const room = await open(desk);
  await room.submit(session);
  const about = async () => (await room.queue()).filter(({ claim }) => claim?.claim === id);
  const [item, ...more] = await about();
  assert.deepEqual([item!.kind, more], ["absence", []]);
  assert.deepEqual(item!.traces!.map(({ handle, query, limits, registries }) => ({ handle, query, limits, registries })), [
    { handle: second, query: "chemistry exams", limits: undefined, registries: [{ registry: "openalex", outcome: "ok", count: 12 }] },
    { handle: first, query: "retrieval for chemistry", limits: [{ name: "year", value: "2019-2021" }], registries: [{ registry: "openalex", outcome: "ok", count: 12 }, { registry: "dblp", outcome: "undetermined" }] },
  ], "in the order of the claim, with the limits, and a silent registry has no number");
  const claim = await room.read(id);
  assert.deepEqual(item!.traces, claim.traces);
  assert.deepEqual(item!.allowedActions.find(({ decision }) => decision === "sign"), { decision: "sign", meaning: "vouches_for_absence", reasonRequired: false });
  assert.ok((await room.queue()).filter((other) => other.claim?.claim !== id).every((other) => other.traces === undefined), "no other kind of claim has searches");
  (await room.decide(answerTo(claim, "sign"))).ok();
  assert.deepEqual(await about(), []);
  await room.stop();
});

test("REVIEW queue: a person sees the search that the kernel counts, and signs nothing whose searches cannot be shown", LONG, async () => {
  const desk = new Desk();
  const facts = { registries: ["openalex"], filters: {}, responses: [] };
  const search = (trace: string, query: string, count: number, session?: string) =>
    desk.record({ type: "search.performed", actor: KERNEL_ACTOR, ...(session ? { session } : { doc: null }), data: { trace, query, results: [{ registry: "openalex", count, ids: [] }], ...facts } });
  const idOf = (trace: string): string => {
    const { handle } = desk.line(`{n ${desk.show({ kind: "search", trace }, "q")}} a study on chemistry exams`);
    return desk.view.claim(handle!)!.id;
  };
  const [twice, apart] = [newId(), newId()];
  search(twice, "chemistry exams", 7, desk.session);
  search(apart, "chemistry tests", 3);
  const [counted, hidden] = [idOf(twice), idOf(apart)];
  search(twice, "something else", 0, desk.session);
  const { session } = desk;
  const room = await open(desk);
  await room.submit(session);
  const items = await room.queue();
  const item = (id: string) => items.find(({ claim }) => claim?.claim === id)!;
  assert.deepEqual(item(counted).traces!.map(({ query, registries }) => [query, registries[0]!.count]), [["chemistry exams", 7]], "the first event of a trace, as in the sentence");
  const signs = (id: string) => item(id).allowedActions.some(({ decision }) => decision === "sign");
  assert.deepEqual([signs(counted), item(hidden).traces, signs(hidden)], [true, [], false]);
  (await room.decide(asked(await room.read(hidden), "sign"))).refused("decision_not_allowed");
  await room.stop();
});

test("REVIEW queue: one item for a work, however many claims cite it, and none for a repeated answer of the registry", LONG, async () => {
  const desk = new Desk();
  const [evidence] = desk.paper({ text: TEXT, section: "results" });
  const ids = desk.write([`{q} [[${evidence} "${ANCHOR}"]]`, `{q} [[${evidence} "${ANCHOR}"]].`].join("\n")).lines.slice(-2).map(({ handle }) => desk.view.claim(handle!)!.id);
  const { session } = desk;
  const room = await open(desk);
  await room.submit(session);
  for (let round = 0; round < 2; round += 1) {
    await room.record(checkOf(DENSE, "D-RETRACT", "retracted", newId(), session));
    await room.settled();
  }
  const sources = async () => (await room.queue()).filter(({ kind }) => kind === "source_check").length;
  assert.equal(await sources(), 1);
  assert.equal(room.events("queue.item_created").filter(({ data }) => data.kind === "source_check").length, 1);
  // One override for all the claims that were listed, and the item is answered.
  const shown = await Promise.all(ids.map((id) => room.read(id)));
  (await room.decide(...shown.map((claim) => answerTo(claim, "override", { reason: "Another part was retracted." })))).ok();
  assert.equal(await sources(), 0);
  await room.stop();
});

test("REVIEW queue: a wording that passes after the auditor has rejected another one waits for a look, and not before", LONG, async () => {
  const desk = new Desk({ auditor: true });
  const [passage] = desk.paper({ text: TEXT, section: "results" });
  desk.verdict(desk.line(`It is much better [[${passage}]].`).handle!, "M-SUPPORT-AUDIT", "fail");
  const { claim } = desk.line(`It is better [[${passage}]].`).claim!;
  const { session } = desk;
  const room = await open(desk);
  await room.submit(session);
  assert.deepEqual([await room.queueOf(claim), (await room.read(claim)).flags], [[], []], "until then it would tell what the auditor thinks");
  await audit(room, session, [{ claim, version: 1, verdict: "pass" }]);
  assert.deepEqual([await room.queueOf(claim), (await room.read(claim)).flags], [["post_audit_revision"], ["post_audit_revision"]]);
  await room.stop();
});

test("REVIEW queue: a signed title comes back when the agent has written under it since, and nobody signs what is not on their screen", LONG, async () => {
  const desk = new Desk();
  const [heading, statement] = desk.write("We compare two systems.", { section: "results", title: "What later work has confirmed" }).lines;
  const [title, own] = [heading!.claim!.claim, statement!.handle!];
  const { session } = desk;
  const room = await open(desk);
  await room.submit(session);
  const first = await room.read(title);
  (await room.decide(answerTo(first, "sign"))).ok();
  assert.deepEqual(await room.queueOf(title), []);
  const signed = await room.read(title);
  await room.revise(session, own, "We compare three systems.");
  await room.submit(session);
  assert.deepEqual(await room.queueOf(title), ["authorial"]);
  const replaces = signed.vector.human!.event;
  assert.equal(refusal(await room.decide({ ...answerTo(first, "sign", { replaces }), basis: signed.basis } as never), "decision_conflict").conflicts![0]!.code, "basis_changed");
  (await room.decide(answerTo(await room.read(title), "sign", { replaces }))).ok();
  assert.deepEqual(await room.queueOf(title), []);
  assert.deepEqual(room.events("human.decided").map((event) => event.session), [session, session], "on another branch another text stands under it");
  await room.stop();
});

test("REVIEW queue: that nothing was found waits for a person who has looked at the searches, and other searches are looked at anew", LONG, async () => {
  const desk = new Desk();
  const [first, other] = [desk.search("retrieval for chemistry"), desk.search("exams in chemistry")];
  const { handle, claim: made } = desk.line(`{n ${first}} a study on chemistry exams`);
  const { claim } = made!;
  const { session } = desk;
  const room = await open(desk);
  await room.submit(session);
  const shown = await room.read(claim);
  assert.deepEqual([await room.queueOf(claim), shown.label, shown.by, shown.traces.map(({ query }) => query)], [["absence"], "verified", "D", ["retrieval for chemistry"]]);
  assert.deepEqual(shown.allowedActions.filter(({ decision }) => decision === "sign"), [{ decision: "sign", meaning: "vouches_for_absence", reasonRequired: false }]);
  (await room.decide(answerTo(shown, "sign"))).ok();
  const signed = await room.read(claim);
  assert.deepEqual([await room.queueOf(claim), signed.label, signed.by, signed.allowedActions.some(({ decision }) => decision === "sign")], [[], "verified", "D", false]);
  await room.revise(session, handle!, `{n ${other}} a study on chemistry exams`);
  await room.submit(session);
  assert.deepEqual([await room.queueOf(claim), (await room.read(claim)).traces.map(({ query }) => query)], [["absence"], ["exams in chemistry"]]);
  await room.stop();
});

test("REVIEW queue: a quotation that its source takes back beside it waits for a person, who can overrule the auditor with a reason", LONG, async () => {
  const desk = new Desk({ auditor: true });
  const [passage] = desk.paper({ text: TEXT, section: "results" });
  const { claim } = desk.line(`{q} [[${passage} "${ANCHOR}"]]`).claim!;
  const { session } = desk;
  const room = await open(desk);
  await room.submit(session);
  const before = await room.read(claim);
  assert.deepEqual([await room.queueOf(claim), before.vector.auditor, before.allowedActions.some(({ decision }) => decision === "sign")], [[], null, false], "its words need nobody");
  const [against] = await audit(room, session, [{ claim, version: 1, verdict: "fail", reason: "out_of_context" }]);
  const shown = await room.read(claim);
  assert.deepEqual([await room.queueOf(claim), shown.label, shown.by, shown.flags], [["auditor_rejected"], "verified", "D", ["out_of_context"]]);
  assert.deepEqual([shown.vector.auditor?.state, shown.vector.auditor?.reason], ["fail", "out_of_context"]);
  assert.deepEqual(shown.allowedActions.filter(({ decision }) => decision === "sign"), [{ decision: "sign", meaning: "overrules_auditor", reasonRequired: true, against }]);
  const { against: _against, reason: _reason, ...blind } = answerTo(shown, "sign", { reason: "x" }) as Record<string, unknown>;
  assert.equal(refusal(await room.decide(blind as never), "decision_conflict").conflicts![0]!.code, "against_mismatch");
  (await room.decide(answerTo(shown, "sign", { reason: "The next sentence speaks of another system." }))).ok();
  const after = await room.read(claim);
  assert.deepEqual([await room.queueOf(claim), after.label, after.by], [[], "verified", "D"]);
  await room.stop();
});

test("REVIEW queue: whoever signs a number that the agent had typed, or computed from its own data, says that they know", LONG, async () => {
  const desk = new Desk({ auditor: true });
  desk.type("simulate.py", "n = 1000\nprint(n, sum(random.random() for _ in range(n)) / n)");
  desk.shell("python simulate.py", "1000 0.496");
  const { claim } = desk.line("In a simulation of 1000 draws the mean is 0.496.").claim!;
  const plain = desk.line("We looked at 12 systems.").claim!.claim;
  // As somebody would have signed who was shown nothing of it.
  desk.decide(desk.view.claims.get(claim)!.handle!, "sign");
  const { session } = desk;
  const room = await open(desk);
  await room.submit(session);
  const [shown, other] = [await room.read(claim), await room.read(plain)];
  const offered = (of: typeof shown) => of.allowedActions.filter(({ decision }) => decision === "sign");
  assert.deepEqual([await room.queueOf(claim), shown.flags], [["authorial_digits"], ["digits", "number_typed", "own_data"]]);
  assert.deepEqual(offered(shown), [{ decision: "sign", meaning: "vouches_for_number", reasonRequired: false, origins: ["number_typed", "own_data"] }]);
  assert.deepEqual(offered(other), [{ decision: "sign", meaning: "vouches_for_number", reasonRequired: false }]);

  const replaces = shown.decision!.event;
  const conflictOf = async (of: typeof shown, more: object) => refusal(await room.decide(asked(of, "sign", more)), "decision_conflict").conflicts![0]!.code;
  assert.equal(await conflictOf(shown, { replaces }), "origins_mismatch", "nothing is said of the origin");
  assert.equal(await conflictOf(shown, { replaces, origins: ["own_data"] }), "origins_mismatch", "one of two");
  assert.equal(await conflictOf(other, { origins: ["own_data"] }), "origins_mismatch", "an origin that the numbers do not have");
  for (const [decision, more] of [["sign", { origins: ["own_data"], against: newId(), reason: "I know better." }], ["accept_unverified", { origins: ["own_data"] }]] as const) (await room.decide(asked(shown, decision, more))).refused("invalid_request");

  // The order of the list says nothing.
  (await room.decide(asked(shown, "sign", { replaces, origins: ["own_data", "number_typed"] }))).ok();
  const signed = await room.read(claim);
  assert.deepEqual([await room.queueOf(claim), signed.label, offered(signed), signed.decision!.origins], [[], "authorial", [], ["number_typed", "own_data"]]);
  const { data } = room.events("human.decided").at(-1)!;
  assert.ok(data.decision === "sign" && "origins" in data);
  assert.deepEqual(data.origins, ["number_typed", "own_data"]);
  assert.deepEqual(await room.queueOf(plain), ["authorial_digits"]);
  (await room.decide(answerTo(other, "sign"))).ok();
  assert.deepEqual(await room.queueOf(plain), []);
  await room.stop();
});
