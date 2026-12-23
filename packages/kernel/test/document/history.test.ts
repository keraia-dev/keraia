// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { describe, test } from "node:test";
import type { CheckReason, Handle, LedgerEvent, Ulid } from "@keraia/schema";
import { foldEvents } from "../../src/core/index.ts";
import { DocumentView, claimObligations, documentModel, documentState, escalateClaim, labelClaims, readFrom, recheckClaims, searchesOf } from "../../src/document/index.ts";
import { Desk, KERNEL, MODEL, PERSON, problemOf } from "./support/desk.ts";
import { RESULTS, WHOLE } from "./support/example.ts";

const LIMITS = "The approach does not improve results for long documents, where the change is −0.3 points, and all of the twelve participants said that it feels slower than the baseline that they know, in 7 of 8 settings, although others disagreed.";

/** A claim event as somebody else could have written it: no command of the kernel would record it. */
const forge = (desk: Desk, type: "claim.revised" | "claim.retracted", claim: Handle, session: Ulid | undefined = desk.session): void => {
  const { id, current } = desk.view.claim(claim)!;
  const { line: _line, ...content } = current.content;
  const doc = desk.ledger.events.at(-1)!.doc;
  if (type === "claim.retracted") desk.record({ type, actor: PERSON, ...(session ? { session } : { doc }), data: { claim: id, version: current.version, reason: "human" } });
  else desk.record({ type, actor: MODEL, session: session!, data: { claim: id, version: current.version + 1, ...content, line: current.content.line, postAudit: false } });
};

/** The view of a history that no ledger of the kernel would hold. */
function changed<T extends LedgerEvent["type"]>(desk: Desk, type: T, change: (event: LedgerEvent<T>) => void): DocumentView {
  const events = structuredClone(desk.ledger.events) as LedgerEvent[];
  for (const event of events) if (event.type === type) change(event as LedgerEvent<T>);
  return new DocumentView(foldEvents(events, documentState), desk.session, readFrom(desk.blobs));
}

describe("what a history holds", () => {
  test("only a plan of this document that a person confirmed in this history opens it for writing", () => {
    const desk = new Desk();
    const [plan, mine] = [desk.id(), desk.id()];
    const other = desk.branch();
    desk.start(mine);
    desk.session = mine;
    const { question, scope } = desk.ledger.events.find((event): event is LedgerEvent<"plan.recorded"> => event.type === "plan.recorded")!.data;
    desk.record({ type: "plan.recorded", actor: MODEL, session: mine, data: { plan, document: "review", version: 1, question, scope, outline: [{ section: "limits", title: "Limits" }, { section: "results", title: "Results" }] } });
    desk.record({ type: "plan.confirmed", actor: PERSON, session: other, data: { plan, auto: false } });
    assert.throws(() => desk.write("Text."), { code: "no_plan" }, "neither the first plan nor this confirmation is of this history");
    for (const actor of [MODEL, KERNEL]) desk.record({ type: "plan.confirmed", actor, session: mine, data: { plan, auto: actor === MODEL } });
    assert.throws(() => desk.write("Text."), { code: "no_plan" }, "a model confirms nothing, and the kernel only if a person chose that");
    assert.deepEqual(desk.view.outline, []);
    desk.record({ type: "plan.confirmed", actor: PERSON, session: mine, data: { plan, auto: false } });
    for (const [section, title] of [["models", "Models"], ["results", "Results"], ["limits", "Limits"]] as const) desk.write("Text.", { section, title });
    assert.deepEqual(documentModel(desk.view).ir.sections.map(({ slug }) => slug), ["limits", "results", "models"], "the order of the plan, and at the end what it does not name");
    const elsewhere = changed(desk, "plan.recorded", (event) => { if (event.data.plan === plan) event.data.document = "another"; });
    assert.deepEqual([elsewhere.planConfirmed, elsewhere.outline], [false, []]);
  });


  test("sessions that continue each other come to an end", () => {
    const desk = new Desk();
    const view = changed(desk, "session.started", (event) => { event.data.continues = { session: desk.session, seq: 1000 }; });
    assert.equal(view.has(desk.ledger.events.at(-1)!), true);
  });

  test("a retracted claim does not come back, and any retraction counts that no session disowns", () => {
    const desk = new Desk();
    const [first, second] = desk.write("One.\nTwo.").lines.slice(1).map(({ handle }) => handle!) as [Handle, Handle];
    desk.retract(first);
    forge(desk, "claim.revised", first);
    forge(desk, "claim.retracted", second, undefined);
    assert.deepEqual([first, second].map((claim) => [desk.view.claim(claim)!.state, desk.label(claim)]), [["retracted", "none"], ["retracted", "none"]]);
  });

  test("an answer ends the one escalation that it names, and a revision ends every waiting", () => {
    const desk = new Desk();
    const claims = desk.write("One.\nTwo.\nThree.\nFour.").lines.slice(1).map(({ handle }) => handle!) as Handle[];
    const ask = (claim: Handle) => escalateClaim(desk, { session: desk.session, actor: MODEL, claim, kind: "question", message: "Is this in scope?", options: ["yes", "no"] }).escalation;
    const [first] = claims.slice(0, 3).map(ask);
    desk.retract(claims[3]!);
    desk.record({ type: "escalation.answered", actor: PERSON, session: desk.session, data: { escalation: first!, answer: desk.blobs.put("yes", { class: "chat" }), option: 0 } });
    const states = () => claims.map((claim) => desk.view.claim(claim)!.state);
    assert.deepEqual(states(), ["active", "escalated", "escalated", "retracted"]);
    desk.revise(claims[1]!, "Two and a half.");
    assert.deepEqual(states(), ["active", "active", "escalated", "retracted"]);
  });

  test("a version is judged by what stood before it, whatever happened to its premises since", () => {
    const desk = new Desk();
    const [a, b] = desk.paper({ text: `${RESULTS}\n\n${LIMITS}` }) as [Handle, Handle];
    const premises = [`It gains 9%-19% [[${a}]].`, `Twelve people find it slower [[${b}]].`, `It helps [[${a}]].`].map((line) => desk.line(line).handle!);
    const written = desk.line(`{i ${premises.join(",")}} So it gains 9%-19%, and twelve people object.`);
    assert.equal(problemOf(written), "ok");
    const inference = written.handle!;
    desk.revise(premises[0]!, `Twelve people find it slower than [[${b}]] a lot.`);
    escalateClaim(desk, { session: desk.session, actor: MODEL, claim: premises[1]!, kind: "question", message: "Is this in scope?", options: ["yes", "no"] });
    desk.retract(premises[2]!);
    assert.deepEqual(recheckClaims(desk, { session: desk.session }), []);
    assert.equal(desk.label(inference), "rejected D inactive_premise", "the label says what holds now");
    assert.equal(problemOf(desk.line(`{i ${premises[0]!}} So it gains 9%-19%.`)), "D-NUM number_missing");
    assert.equal(problemOf(desk.line(`{i ${premises[1]!}} So it loses.`)), "D-KIND inactive_premise", "nobody builds on what waits for an answer");
  });

  test("a file that is read again as another work leaves the earlier citations where they were", () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: RESULTS, file: "one PDF" }) as [Handle];
    const quote = (handle: Handle) => desk.line(`{q} [[${handle} ${WHOLE}]]`).handle!;
    const claim = quote(a);
    const [b] = desk.paper({ id: "doi:10.1000/other", text: RESULTS, file: "one PDF", origin: "registry:abstract", redistributable: false, checks: { "D-SNAPSHOT-ID": "other_work" } }) as [Handle];
    const cited = (handle: Handle) => { const { source, facts } = desk.view.fragment(desk.view.claim(handle)!.current.content.evidence[0]!.fragment)!; return [source, facts.origin, facts.redistributable, desk.label(handle)]; };
    assert.deepEqual(cited(claim), ["doi:10.1000/dense", "oa:acl", true, "verified D"]);
    assert.deepEqual(cited(quote(b)), ["doi:10.1000/other", "registry:abstract", false, "rejected D other_work"]);
  });

  test("what a file hides is flagged for every source it is filed under, though nobody extracts it twice", () => {
    const desk = new Desk();
    const page = { text: RESULTS, file: "one page", origin: "web" } as const;
    const flagsOf = ([handle]: Handle[]) => desk.status(desk.line(`{q} [[${handle} ${WHOLE}]]`).handle!).flags;
    assert.deepEqual(flagsOf(desk.paper({ ...page, id: "url:https://example.org/a", hidden: true })), ["hidden_text", "web_source"]);
    assert.deepEqual(flagsOf(desk.paper({ ...page, id: "url:https://example.org/b", isKnown: true })), ["hidden_text", "web_source"]);
    assert.deepEqual(flagsOf(desk.paper({ ...page, id: "url:https://example.org/c" })), ["web_source"], "a later extraction replaces the earlier one");
  });

  test("a deterministic result without a session is one of no history", () => {
    const desk = new Desk();
    const claim = desk.line("We think so.").handle!;
    const { id } = desk.view.claim(claim)!;
    desk.record({ type: "check.recorded", actor: KERNEL, doc: desk.ledger.events.at(-1)!.doc, data: { check: desk.id(), target: { claim: id, version: 1 }, code: "D-KIND", algorithm: "D-KIND@1", inputs: [], flags: [], verdict: "fail", reason: "malformed_line" } });
    assert.equal(desk.label(claim), "authorial");
  });

  test("a handle that stands for another kind of thing than its letter says binds nothing", () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: RESULTS }) as [Handle];
    desk.line(`It helps [[${a}]].`);
    const [claim] = desk.view.claims.keys() as Iterable<Ulid> as [Ulid];
    const { target } = desk.view.resolve(a, Infinity)!;
    desk.record({ type: "handle.issued", actor: KERNEL, session: desk.session, data: { handle: "e:zzzzz", target: { kind: "claim", claim }, document: "review" } });
    desk.record({ type: "handle.issued", actor: KERNEL, session: desk.session, data: { handle: "c:zzzzz", target, document: "review" } });
    assert.equal(problemOf(desk.line("It helps [[e:zzzzz]].")), "D-HANDLE wrong_handle_kind");
    assert.equal(problemOf(desk.line("{i c:zzzzz} So it helps.")), "D-HANDLE wrong_handle_kind");
  });

  test("a damaged text is not one that is missing", () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: RESULTS }) as [Handle];
    writeFileSync(desk.blobs.path(desk.blobs.put(RESULTS, { class: "source_text", sources: ["doi:10.1000/dense"] }).sha256), `${RESULTS} `);
    assert.throws(() => desk.line(`It helps [[${a}]].`), { code: "corrupt" });
  });
});

test("a plan that the kernel confirms, because a person chose so, opens the document as well", () => {
  const desk = new Desk();
  const view = changed(desk, "plan.confirmed", (event) => { event.actor = KERNEL; event.data.auto = true; });
  assert.equal(view.planConfirmed, true);
  assert.deepEqual(view.outline, desk.view.outline);
});

test("what a claim still needs before a release", () => {
  const desk = new Desk();
  const [a] = desk.paper({ text: RESULTS }) as [Handle];
  const [b] = desk.paper({ id: "doi:10.1000/b", text: LIMITS, checks: { "D-RETRACT": null } }) as [Handle];
  const quote = (handle: Handle, anchor: string) => desk.line(`{q} [[${handle} ${anchor}]]`).handle!;
  const [good, unchecked, weak] = [quote(a, WHOLE), quote(b, '"The approach does not" … "although others disagreed."'), desk.line(`It helps [[${a}]].`).handle!];
  const infer = (premise: Handle) => desk.line(`{i ${premise}} So it is worth a try.`).handle!;
  const [bare, signed, shaky] = [infer(good), infer(good), infer(weak)];
  const [digits, own] = [desk.line("We ran 50 trials.").handle!, desk.line("We think so.").handle!];
  const [title] = desk.write("We think so, too.", { section: "limits", title: "Limits" }).lines.map(({ handle }) => handle!) as [Handle];
  const nothing = desk.line(`{n ${desk.search("retrieval for chemistry")}} a study on chemistry exams`).handle!;
  assert.equal(desk.label(nothing), "verified D");
  for (const claim of [signed, shaky]) desk.decide(claim, "sign");
  const needs = () => { const statuses = labelClaims(desk.view); return Object.fromEntries([good, unchecked, weak, bare, signed, shaky, digits, own, title, nothing].map((claim, i) => [i, claimObligations(desk.view, [statuses.get(desk.view.claim(claim)!.id)!]).map((need) => { assert.deepEqual("claim" in need && need.claim, { claim: desk.view.claim(claim)!.id, version: 1 }); return need.code; }).join()])); };
  const expected = { 0: "", 1: "pending_check", 2: "unverified_claim", 3: "unsigned_inference", 4: "", 5: "unverified_claim", 6: "unsigned_digits", 7: "unsigned_authorial", 8: "unsigned_authorial", 9: "unsigned_absence" };
  assert.deepEqual(needs(), expected);
  desk.decide(digits, "sign");
  desk.decide(bare, "sign");
  desk.checkSource("doi:10.1000/b", "D-RETRACT", "pass");
  assert.deepEqual(needs(), { ...expected, 1: "", 3: "", 6: "" });
  desk.checkSource("doi:10.1000/dense", "D-RETRACT", "retracted" satisfies CheckReason);
  assert.equal(needs()[0], "", "a rejected claim is not in the document");
});

test("nobody but a person answers for the author's own words: sentences, titles, and what is said to be absent", () => {
  // No policy makes this duty go away.
  const desk = new Desk({ policy: { human: { sample_size: 0, sign_plan: false } } });
  const search = desk.search("is superior in every language");
  const [title, own, absent] = desk.write(`Dense retrieval wins.\n{n ${search}} exceptions`).lines.map(({ handle }) => handle!) as [Handle, Handle, Handle];
  const owed = () => claimObligations(desk.view, labelClaims(desk.view).values()).map(({ code, claim }) => `${code} ${[title, own, absent].findIndex((handle) => desk.view.claim(handle)!.id === claim!.claim)}`);
  const all = ["unsigned_authorial 0", "unsigned_authorial 1", "unsigned_absence 2"];
  assert.deepEqual(owed(), all);
  for (const actor of [MODEL, KERNEL]) for (const claim of [title, own, absent]) desk.decide(claim, "sign", actor);
  assert.deepEqual(owed(), all, "a program signs nothing");
  for (const claim of [title, own, absent]) desk.decide(claim, "sign");
  assert.deepEqual(owed(), []);
  assert.deepEqual([title, own, absent].map((claim) => desk.label(claim)), ["authorial", "authorial", "verified D"], "the signature changes no label");
  desk.revise(own, "Dense retrieval wins always.");
  desk.revise(absent, `{n ${search}} exceptions to it`);
  assert.deepEqual(owed(), all, "another version is another statement, and the title was signed above the old ones");
  desk.decide(title, "sign");
  desk.decide(own, "request_revision");
  desk.decide(absent, "reject");
  assert.deepEqual(owed(), all.slice(1, 2), "what is not in the document needs no signature");
});

test("a signature on a title covers what stands under it, and lapses when somebody else changes that", () => {
  const scene = () => {
    const desk = new Desk({ auditor: true });
    const [passage] = desk.paper({ text: RESULTS }) as [Handle];
    const [title, first, second] = desk.write(`We compare two systems.\nDense retrieval wins [[${passage}]].`, { section: "results", title: "What later work has confirmed" }).lines.map(({ handle }) => handle!) as [Handle, Handle, Handle];
    desk.decide(title, "sign");
    const isOwed = () => claimObligations(desk.view, [desk.status(title)]).length > 0;
    assert.equal(isOwed(), false);
    return { desk, passage, title, first, second, isOwed };
  };
  type Scene = ReturnType<typeof scene>;
  const same = { section: "results", title: "What later work has confirmed" };
  const lapses: [string, (scene: Scene) => void][] = [
    ["a new statement", ({ desk }) => { desk.write("Nobody has refuted it.", { ...same, mode: "append" }); }],
    ["another version", ({ desk, first }) => { desk.revise(first, "We compare three systems."); }],
    ["a statement less", ({ desk, first }) => { desk.retract(first); }],
    ["a section written anew under the same title", ({ desk }) => { desk.write("We compare three systems.", same); }],
  ];
  for (const [what, change] of lapses) {
    const all = scene();
    const { basis } = all.desk.status(all.title);
    change(all);
    assert.equal(all.isOwed(), true, what);
    assert.notEqual(all.desk.status(all.title).basis, basis, "whoever still has the old text on the screen cannot sign the new one");
    all.desk.decide(all.title, "sign");
    assert.equal(all.isOwed(), false);
  }
  const holds: [string, (scene: Scene) => void][] = [
    ["a change in another section", ({ desk }) => { desk.write("Nobody has refuted it.", { section: "limits", title: "Limits" }); }],
    ["a person who writes there has seen the title", ({ desk, first }) => { desk.revise(first, "We compare three systems.", PERSON); }],
    ["so has one who takes something out", ({ desk, first, second }) => { desk.decide(first, "retract"); desk.decide(second, "reject"); desk.retract(first, PERSON); }],
    ["a verdict changes no text", ({ desk, second }) => { desk.verdict(second, "M-SUPPORT-AUDIT", "fail"); }],
    ["a signature under a statement", ({ desk, first }) => { desk.decide(first, "sign"); }],
    ["another branch", ({ desk }) => { const here = desk.session; desk.session = desk.branch(); desk.write("Nobody has refuted it.", { ...same, mode: "append" }); desk.session = here; }],
  ];
  for (const [what, change] of holds) {
    const all = scene();
    change(all);
    assert.equal(all.isOwed(), false, what);
  }
});

test("the title of the document waits until a person has read it in a plan, whatever the policy says", () => {
  const title = "Dense retrieval beats BM25 on every question";
  const owed = (desk: Desk) => claimObligations(desk.view, []);
  const planned = (desk: Desk, question: string, outline = "Results", actor = PERSON) => {
    const plan = desk.id();
    desk.record(
      { type: "plan.recorded", actor: MODEL, session: desk.session, data: { plan, document: "review", version: 2, question, scope: { registries: ["openalex"], include: [], exclude: [] }, outline: [{ section: "results", title: outline }] } },
      { type: "plan.confirmed", actor, session: desk.session, data: { plan, auto: actor !== PERSON } },
    );
    return plan;
  };
  assert.deepEqual(owed(new Desk({ title })), [], "whoever confirms a plan reads its question");

  const desk = new Desk({ title, unread: true });
  const { plan } = desk.view;
  assert.deepEqual(owed(desk), [{ code: "unsigned_plan", plan }]);
  desk.write("We compare two systems.");
  const later = planned(desk, "How do they compare?");
  planned(desk, title, "Results", KERNEL);
  const sign = (actor: typeof PERSON, plan: Ulid) => desk.record({ type: "human.decided", actor, session: desk.session, data: { decision: "sign_plan", plan } });
  sign(KERNEL, plan!);
  sign(PERSON, later);
  assert.deepEqual(owed(desk), [{ code: "unsigned_plan", plan }], "a person has read another title, and the kernel reads nothing");
  sign(PERSON, plan!);
  assert.deepEqual(owed(desk), []);
  for (const words of [[title], ["How do they compare?", title]] as [string, string?][]) {
    const next = new Desk({ title, unread: true });
    planned(next, ...words);
    assert.deepEqual(owed(next), [], "a document of one section is called like it");
  }
});

test("a quotation that the auditor sees taken out of its context stays verified, and waits for a person who disagrees with him", () => {
  const desk = new Desk({ auditor: true });
  const [passage] = desk.paper({ text: RESULTS }) as [Handle];
  const claim = desk.line(`{q} [[${passage} ${WHOLE}]]`).handle!;
  const state = (handle = claim) => { const status = desk.status(handle); return [desk.label(handle), ...status.flags, ...claimObligations(desk.view, [status]).map(({ code }) => code)]; };
  const judge = (handle: Handle, verdict: "pass" | "fail" | "inconclusive") => desk.verdict(handle, "M-SUPPORT-AUDIT", verdict, undefined, verdict === "fail" ? { reason: "out_of_context" } : {});
  assert.deepEqual(state(), ["verified D"], "without a verdict nothing waits");
  const verdict = judge(claim, "fail");
  const disputed = ["verified D", "out_of_context", "disputed_quote"];
  assert.deepEqual(state(), disputed);
  desk.decide(claim, "sign");
  assert.deepEqual(state(), disputed, "a signature that does not name the verdict was given without knowing it");
  desk.signAgainst(claim, verdict);
  assert.deepEqual(state(), ["verified D", "out_of_context"]);
  const again = desk.line(`{q} [[${passage} ${WHOLE}]]`).handle!;
  assert.deepEqual(state(again), disputed, "the same words elsewhere have the same verdict, and nobody has signed them there");
  desk.decide(again, "reject");
  assert.deepEqual(state(again), ["rejected H", "out_of_context"]);

  // What only adds detail beside it takes nothing back, and an auditor who cannot tell holds nothing up.
  const [other, third] = desk.paper({ id: "doi:10.1000/other", text: `${LIMITS}\n\n${LIMITS.replace("long", "short")}` }) as [Handle, Handle];
  for (const [place, answer] of [[other, "pass"], [third, "inconclusive"]] as const) {
    const quote = desk.line(`{q} [[${place} "The approach does not" … "although others disagreed."]]`).handle!;
    judge(quote, answer);
    assert.deepEqual(state(quote), ["verified D"], answer);
  }
});

test("a signature under a claim of absence is bound to its searches: another one, or one that changed, lets it lapse", () => {
  const desk = new Desk();
  const [first, second] = [desk.search("dense retrieval for chemistry", ["openalex", "dblp"], ["openalex"], { year: "2020" }), desk.search("chemistry exams")];
  const claim = desk.line(`{n ${first}} a study on exams`).handle!;
  const owed = () => claimObligations(desk.view, [desk.status(claim)]).map(({ code }) => code);
  const shown = () => searchesOf(desk.view, desk.view.claim(claim)!.current.content.traces ?? []);
  const [search] = shown();
  assert.deepEqual(
    [search!.query, search!.filters, search!.answers, search!.silent], ["dense retrieval for chemistry", { year: "2020" }, [{ registry: "openalex", count: 12, ids: ["W1", "W2"] }], ["dblp"]],
    "who was asked for what, who answered with how much, and who did not",
  );
  assert.equal(search!.at, desk.view.state.traces.get(search!.trace)!.ts);

  desk.decide(claim, "sign");
  assert.deepEqual(owed(), []);
  desk.search("dense retrieval for chemistry");
  assert.deepEqual(owed(), [], "a search that the claim does not name says nothing about it");

  // Whoever records under a used ID exchanges nothing: the signature is under what was there when it was given.
  const { type, data } = desk.view.state.traces.get(search!.trace)!;
  desk.record({ type, actor: KERNEL, session: desk.session, data: { ...data, query: "something else", results: [{ registry: "dblp", count: 0, ids: [] }] } });
  assert.deepEqual(shown(), [search]);

  for (const traces of [`${first},${second}`, `${second}`, `${second},${first}`]) {
    desk.revise(claim, `{n ${traces}} a study on exams`);
    assert.deepEqual(owed(), ["unsigned_absence"], traces);
    assert.deepEqual(shown().map(({ query }) => query), traces.split(",").map((handle) => (handle === first ? "dense retrieval for chemistry" : "chemistry exams")));
    desk.decide(claim, "sign");
    assert.deepEqual(owed(), []);
  }
});
