// SPDX-License-Identifier: AGPL-3.0-only

// Who took part in a document, and what follows from that and what does not (docs/agents/design.md, sections 5 and 8).

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Handle, LedgerEvent } from "@keraia/schema";
import { foldEvents, jcs } from "../../../kernel/src/core/index.ts";
import { DocumentView, buildDocument, documentModel, documentState, labelClaims, readFrom } from "../../../kernel/src/document/index.ts";
import { searchAccount } from "../../../kernel/src/document/model.ts";
import { isAcceptable, releaseObligations } from "../../../kernel/src/release/release.ts";
import { Desk, MODEL, PERSON, auditor, problemOf } from "../../../kernel/test/document/support/desk.ts";
import { RESULTS } from "../../../kernel/test/document/support/example.ts";
import { Gate } from "../verify/support/gate.ts";
import { ask, step, withoutTalk } from "./support.ts";

const eventsOf = (desk: Desk, session: string): LedgerEvent[] => desk.ledger.events.filter((event) => event.session === session);
const families = (desk: Desk): string[] => [...desk.view.colleagues()].sort();

describe("a conversation", () => {
  test("is covered by the history that asked for it, and does not belong to it", () => {
    const desk = new Desk();
    const { conversation } = ask(desk, { during: () => { desk.search("retrieval"); } });
    const { view } = desk;
    for (const event of eventsOf(desk, conversation)) assert.deepEqual([view.has(event), view.covers(event)], [false, true], event.type);
    for (const event of eventsOf(desk, desk.session)) assert.deepEqual([view.has(event), view.covers(event)], [true, true], event.type);
    assert.ok(view.covers({ seq: 0 }) && view.has({ seq: 0 }), "what names no session belongs to everybody");
  });

  test("is one of the histories that asked, and of no other", () => {
    const desk = new Desk();
    const first = desk.session;
    const early = desk.branch();
    desk.session = first;
    const { conversation } = ask(desk, { family: "faux/b" });
    const late = desk.branch();
    const plain = desk.branch();
    desk.session = first;
    desk.continue();
    const isSeen = (session: string) => {
      desk.session = session;
      return eventsOf(desk, conversation).map((event) => desk.view.covers(event));
    };
    const present = desk.session;
    assert.ok(isSeen(present).every((seen) => seen), "a session that goes on");
    assert.ok(isSeen(late).every((seen) => seen), "a branch that begins behind the answer");
    assert.ok(isSeen(early).every((seen) => !seen), "a branch that begins before the question");
    desk.session = early;
    assert.deepEqual(families(desk), []);
    desk.session = plain;
    assert.deepEqual(families(desk), ["faux/b"]);
  });

  test("is no branch that somebody made: such a session is covered by nobody else", () => {
    const desk = new Desk();
    const other = desk.branch();
    step(desk, other, { kind: "model", role: "generator", provider: "faux", model: "gen-2", family: "faux/c" });
    for (const event of eventsOf(desk, other)) assert.equal(desk.view.covers(event), false);
    assert.deepEqual(families(desk), []);
  });

  test("gives no claim anything to rest on (AGENT-40, AGENT-54)", () => {
    const desk = new Desk();
    const found: Handle[] = [];
    ask(desk, { during: () => { found.push(...desk.paper({ text: RESULTS }), desk.search("retrieval for chemistry")); } });
    const [passage, trace] = [found[0]!, found.at(-1)!];
    assert.equal(problemOf(desk.line(`It helps [[${passage}]].`)), "D-READ-ORDER not_read_before");
    assert.equal(problemOf(desk.line(`{n ${trace}} retrieval for chemistry exams`)), "D-READ-ORDER not_read_before");
    assert.equal(desk.view.resolve(passage, Number.POSITIVE_INFINITY)!.read, false);
    // The kernel shows it to the writer, and only from then on it can be cited.
    const target = desk.view.resolve(passage, Number.POSITIVE_INFINITY)!.target;
    desk.record({ type: "handle.issued", actor: { kind: "kernel", version: "0.1.0" }, session: desk.session, data: { handle: passage, document: "review", target } });
    assert.equal(problemOf(desk.line(`It helps [[${passage}]].`)), "ok");
  });

  test("is in the account of the search with everything it has looked for and read (AGENT-53)", () => {
    const desk = new Desk();
    desk.search("dense retrieval");
    const [own] = desk.paper({ text: RESULTS });
    desk.show({ kind: "work", id: "doi:10.1000/dense" }, "s");
    desk.line(`It helps [[${own}]].`);
    const account = () => searchAccount(documentModel(desk.view));
    const before = account();
    ask(desk, { during: () => {
      desk.search("retrieval that fails", ["openalex", "dblp"], ["openalex"]);
      desk.show({ kind: "work", id: "doi:10.1000/other" }, "s");
      desk.paper({ id: "doi:10.1000/other", text: "Another text that nobody but the colleague has read in this whole project, and that is long enough." });
    } });
    const after = account();
    assert.deepEqual([before.registries.map(({ registry, searches }) => [registry, searches]), before.candidates, before.read.full_text, before.unanswered], [[["openalex", 1]], 1, 1, []]);
    assert.deepEqual([after.registries.map(({ registry, searches }) => [registry, searches]), after.candidates, after.read.full_text, after.unanswered], [[["openalex", 2]], 2, 2, ["dblp"]]);
    assert.equal(after.cited, before.cited, "what it has read is not cited by that");
  });
});

describe("the models that answered", () => {
  test("are all that did, each family once, and not those that failed (AGENT-44)", () => {
    const desk = new Desk();
    assert.deepEqual(families(desk), []);
    const { conversation } = ask(desk, { family: "faux/b" });
    ask(desk, { family: "faux/b", follow: conversation });
    ask(desk, { family: "unknown" });
    ask(desk, { family: "faux/d", how: "fails" });
    ask(desk, { family: "faux/e", how: "is stopped" });
    assert.deepEqual(families(desk), ["faux/b", "unknown"]);
    desk.continue();
    assert.deepEqual(families(desk), ["faux/b", "unknown"], "a session that goes on has them, too");
  });

  /** One statement that rests on the word of the auditor alone, who is of faux/b. */
  const audited = (options: ConstructorParameters<typeof Gate>[0] = {}) => {
    const gate = new Gate(options);
    const claims = [gate.source(), gate.source("doi:10.1000/other")].map((passage) => gate.claim(`It helps [[${passage}]].`));
    gate.audit(Object.fromEntries(claims.map((claim) => [claim, "pass"])));
    return { gate, claims, kin: () => gate.found("same_family_auditor") };
  };

  test("make an auditor of their family no independent one, whoever wrote the sentences (AGENT-44)", () => {
    for (const [family, count] of [["faux/b", 2], ["faux/c", 0], ["unknown", 2]] as const) {
      const { gate, kin } = audited();
      assert.deepEqual(kin(), []);
      ask(gate, { family });
      assert.deepEqual(kin(), count === 0 ? [] : [{ code: "same_family_auditor", count }], family);
      const [open] = kin();
      if (!open) continue;
      assert.equal(isAcceptable(open, gate.view.policy), true);
      gate.accept(open);
      assert.deepEqual(kin(), []);
    }
  });

  test("cannot be accepted as auditors where the policy forbids it (AGENT-44)", () => {
    const { gate, kin } = audited({ policy: { support: { same_family_auditor: "forbid" } } });
    ask(gate);
    const [open] = kin();
    assert.equal(isAcceptable(open!, gate.view.policy), false);
    gate.accept(open!);
    assert.equal(kin().length, 1);
  });

  test("count for a document that a person wrote, too: the family of its auditor has to be another one", () => {
    const gate = new Gate();
    const claim = gate.claim(`It helps [[${gate.source()}]].`, PERSON);
    gate.audit({ [claim]: "pass" });
    assert.deepEqual(gate.found("same_family_auditor"), []);
    ask(gate);
    assert.deepEqual(gate.found("same_family_auditor"), [{ code: "same_family_auditor", count: 1 }]);
  });

  test("are not held against an auditor on another branch, or against one whose word nothing rests on", () => {
    const { gate } = audited();
    const main = gate.session;
    gate.session = gate.branch();
    ask(gate);
    gate.session = main;
    assert.deepEqual(gate.found("same_family_auditor"), []);
    const silent = new Gate();
    silent.claim(`It helps [[${silent.source()}]].`);
    ask(silent);
    assert.deepEqual(silent.found("same_family_auditor"), []);
  });
});

describe("that agents agree", () => {
  test("changes no label, no obligation but that about the auditor, and no byte of the document (AGENT-45)", () => {
    const desk = new Desk({ auditor: true });
    const [passage] = desk.paper({ text: RESULTS });
    const claims = [`It helps [[${passage}]].`, "We looked at three systems.", `It gains 77% [[${passage}]].`, `It helps a lot [[${passage}]].`].map((line) => desk.line(line).handle!).filter((handle) => handle);
    desk.verdict(claims[0]!, "M-SUPPORT-CHECK", "pass");
    ask(desk, { family: "faux/c", during: () => { desk.verdict(claims[0]!, "M-SUPPORT-CHECK", "pass", { kind: "tool", name: "minicheck", version: "1" }); } });
    desk.verdict(claims[0]!, "M-SUPPORT-AUDIT", "pass", auditor());
    ask(desk, { family: "faux/c" });
    const view = (events: readonly LedgerEvent[]) => new DocumentView(foldEvents(events, documentState), desk.session, readFrom(desk.blobs));
    const labels = (one: DocumentView) => jcs([...labelClaims(one)].map(([claim, { result }]) => [claim, result]) as never);
    const [with_, without] = [view(desk.ledger.events), view(withoutTalk(desk.ledger.events))];
    assert.ok(withoutTalk(desk.ledger.events).length < desk.ledger.events.length - 10);
    assert.equal(labels(with_), labels(without));
    const seen = (one: DocumentView) => { const { view: _, ...model } = documentModel(one); return JSON.stringify(model, (_key, value: unknown) => (value instanceof Map ? [...value] : value)); };
    assert.equal(seen(with_), seen(without));
    const open = (events: readonly LedgerEvent[]) => releaseObligations({ of: (projection) => foldEvents(events, projection), read: readFrom(desk.blobs), branch: desk.session, release: desk.id(), at: "2026-12-03T11:00:00.000Z" });
    assert.deepEqual(open(desk.ledger.events), open(withoutTalk(desk.ledger.events)));
  });

  test("a verdict that somebody records in a conversation is one about nothing (AGENT-42)", () => {
    const desk = new Desk({ auditor: true });
    const [passage] = desk.paper({ text: RESULTS });
    const claim = desk.line(`It helps [[${passage}]].`, { actor: MODEL }).handle!;
    const before = desk.label(claim);
    ask(desk, { during: () => {
      const session = desk.session;
      desk.verdict(claim, "M-SUPPORT-AUDIT", "pass", auditor());
      assert.equal(desk.session, session);
    } });
    assert.equal(desk.label(claim), before);
  });
});

test("a build says what the conversations have looked for (AGENT-53)", () => {
  const desk = new Desk();
  const [own] = desk.paper({ text: RESULTS });
  desk.line(`It helps [[${own}]].`);
  desk.search("dense retrieval");
  ask(desk, { during: () => { desk.search("retrieval that fails"); } });
  buildDocument(desk, { session: desk.session, out: desk.project.paths.out, profile: "draft" });
  const { data } = desk.ledger.events.at(-1) as LedgerEvent<"document.built">;
  const { search } = desk.blobs.getJson(data.report) as { search: { registries: { searches: number }[] } };
  assert.deepEqual(search.registries.map(({ searches }) => searches), [2]);
});
