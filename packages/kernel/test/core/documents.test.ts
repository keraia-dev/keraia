// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type LedgerEvent, type NewEvent, SchemaError } from "@keraia/schema";
import { GENESIS, Ledger, LedgerError, type LedgerErrorCode, jcs } from "../../src/core/index.ts";
import { fakeRuntime, tempDir } from "../support/env.ts";
import { KERNEL, glossary, hash, hashOf, start, ulid } from "../support/events.ts";

const [A, B] = [ulid(1), ulid(2)];
const resumed = (session: string): NewEvent => ({ type: "session.resumed", actor: KERNEL, session, data: { cause: "user" } });
const checked = (verdict: "pass" | "fail", extra: Partial<NewEvent> = {}): NewEvent => {
  const common = { check: ulid(50), target: { claim: ulid(40), version: 1 }, code: "M-SUPPORT-AUDIT", algorithm: "M-SUPPORT@1", inputs: [], flags: [] } as const;
  return { type: "check.recorded", actor: KERNEL, data: verdict === "pass" ? { ...common, verdict } : { ...common, verdict, reason: "not_supported" }, ...extra } as NewEvent;
};
const create = (...events: [NewEvent, ...NewEvent[]]) => Ledger.create(tempDir(), events, { runtime: fakeRuntime() });
const refuses = (code: LedgerErrorCode, action: () => unknown, message?: RegExp) =>
  assert.throws(action, (error: unknown) => error instanceof LedgerError && error.code === code && (message?.test(error.message) ?? true));

/** Replaces the ledger by a consistently forged one, head included: only the meaning of the events can give it away. */
function forge(dir: string, events: readonly LedgerEvent[], change: (event: LedgerEvent) => unknown): void {
  let prev = GENESIS;
  const lines = events.map((event) => {
    const linked = { ...event, ...(change(event) as object), prev } as LedgerEvent;
    prev = hashOf(linked);
    return `${jcs({ ...linked, hash: prev })}\n`;
  });
  writeFileSync(join(dir, "events.jsonl"), lines.join(""));
  writeFileSync(join(dir, "head"), jcs({ seq: events.length - 1, hash: prev }));
}

describe("the document of an event", () => {
  test("gets its ID with the first event that names the slug, before the document is created", () => {
    const ledger = create(glossary("a"), start(A, "survey"), resumed(A), start(B, "thesis"), resumed(B));
    const docs = ledger.events.map((event) => event.doc);
    assert.equal(docs[0], null);
    assert.match(docs[1]!, /^[0-9a-f]{32}$/);
    assert.equal(docs[2], docs[1], "an event of a session belongs to the document of the session");
    assert.notEqual(docs[3], docs[1]);
    assert.equal(docs[4], docs[3]);
    ledger.close();
  });

  test("keeps its ID in later sessions and after reopening", () => {
    const dir = tempDir();
    Ledger.create(dir, [start(A, "survey")], { runtime: fakeRuntime() }).close();
    const ledger = Ledger.open(dir, { runtime: fakeRuntime(2) });
    const [again, resumedA, other] = ledger.append([start(B, "survey"), resumed(A), start(ulid(3), "thesis")]);
    assert.equal(again!.doc, ledger.events[0]!.doc);
    assert.equal(resumedA!.doc, ledger.events[0]!.doc);
    assert.notEqual(other!.doc, again!.doc);
    ledger.close();
  });

  test("must be said where nothing tells it, and cannot be forgotten", () => {
    const ledger = create(start(A, "survey"));
    const doc = ledger.events[0]!.doc!;
    refuses("wrong_document", () => ledger.append([checked("fail")]), /say which/);
    assert.equal(ledger.append([checked("fail", { doc })])[0]!.doc, doc);
    assert.equal(ledger.append([checked("pass", { doc: null })])[0]!.doc, null);
    refuses("wrong_document", () => ledger.append([checked("fail", { doc: "f".repeat(32) })]), /unknown/);
    // An audit always belongs to a document, whatever the caller claims.
    const audit: NewEvent = { type: "escalation.answered", actor: KERNEL, doc: null, data: { escalation: ulid(4), answer: { sha256: hash("b"), class: "chat" } } };
    assert.throws(() => ledger.append([audit]), SchemaError);
    ledger.close();
  });

  test("cannot contradict the session or the slug", () => {
    const ledger = create(start(A, "survey"), start(B, "thesis"));
    const [survey, thesis] = ledger.events.map((event) => event.doc!) as [string, string];
    refuses("wrong_document", () => ledger.append([{ ...resumed(A), doc: thesis }]));
    refuses("wrong_document", () => ledger.append([{ ...resumed(A), doc: null }]));
    refuses("wrong_document", () => ledger.append([start(A, "thesis")]), /another document/);
    refuses("wrong_document", () => ledger.append([start(A, "third")]), /another document/);
    for (const doc of [survey, "f".repeat(32), null]) refuses("wrong_document", () => ledger.append([{ ...start(ulid(3), "third"), doc }]));
    refuses("wrong_document", () => ledger.append([resumed(ulid(7))]), /has not started/);
    assert.equal(ledger.append([{ ...resumed(A), doc: survey }])[0]!.doc, survey);
    ledger.close();
  });

  test("a refused batch leaves no trace, not even a reserved ID", () => {
    const ledger = create(glossary("a"));
    assert.throws(() => ledger.append([start(A, "survey"), { ...glossary("b"), data: {} } as never]), SchemaError);
    refuses("wrong_document", () => ledger.append([resumed(A)]), /has not started/);
    assert.equal(ledger.append([start(A, "thesis"), resumed(A)]).length, 2);
    ledger.close();
  });

  test("is checked on load, even in a ledger with a perfect chain", () => {
    const dir = tempDir();
    const ledger = Ledger.create(dir, [start(A, "survey"), start(B, "thesis"), resumed(A), resumed(B)], { runtime: fakeRuntime() });
    ledger.close();
    const thesis = ledger.events[1]!.doc;
    forge(dir, ledger.events, () => ({}));
    assert.equal(Ledger.read(dir).length, 4);
    forge(dir, ledger.events, (event) => (event.seq === 2 ? { doc: thesis } : {}));
    refuses("corrupt", () => Ledger.read(dir), /line 2/);
    refuses("corrupt", () => Ledger.open(dir));
    // Two documents with one ID, and a named document without an ID.
    const survey = ledger.events[0]!.doc;
    forge(dir, ledger.events, (event) => (event.doc === thesis ? { doc: survey } : {}));
    refuses("corrupt", () => Ledger.read(dir), /line 1/);
    forge(dir, ledger.events.slice(0, 2), (event) => (event.seq === 1 ? { doc: null } : {}));
    refuses("corrupt", () => Ledger.read(dir), /line 1/);
  });
});

describe("the counts of session.ended", () => {
  const ended = (session?: string): NewEvent => ({ type: "session.ended", actor: KERNEL, ...(session ? { session } : { doc: null }), data: { reason: "completed" } });
  const counts = (event: LedgerEvent | undefined) => (event as LedgerEvent<"session.ended">).data.counts;

  test("are what the session recorded before, in earlier appends and in the same one", () => {
    const ledger = create(glossary("a"), start(A, "survey"), checked("pass", { session: A }), start(B, "survey"), checked("fail", { session: B }));
    const [, , end] = ledger.append([checked("fail", { session: A }), checked("pass", { session: A }), ended(A)]);
    assert.deepEqual(counts(end), { events: 4, claims: 0, checks: { pass: 2, fail: 1, inconclusive: 0 } });
    ledger.close();
  });

  test("count events without a session for a run without a session, such as check-bib", () => {
    const ledger = create(glossary("a"), checked("fail", { doc: null }));
    const [end] = ledger.append([ended()]);
    assert.deepEqual(counts(end), { events: 2, claims: 0, checks: { pass: 0, fail: 1, inconclusive: 0 } });
    assert.equal(end!.doc, null);
    ledger.close();
  });

  test("cannot be dictated by the caller, and a ledger with other counts does not load", () => {
    const dir = tempDir();
    const lie = { events: 0, claims: 0, checks: { pass: 9, fail: 0, inconclusive: 0 } };
    const ledger = Ledger.create(dir, [start(A, "survey"), checked("fail", { session: A }), { ...ended(A), data: { reason: "completed", counts: lie } } as unknown as NewEvent], { runtime: fakeRuntime() });
    ledger.close();
    assert.equal(counts(ledger.events[2]).checks.fail, 1);
    assert.ok(readFileSync(join(dir, "events.jsonl"), "utf8").includes('"fail":1'));
    const truth = counts(ledger.events[2]);
    const lies = [lie, { ...truth, events: 1 }, { ...truth, claims: 1 }, ...(["pass", "fail", "inconclusive"] as const).map((verdict) => ({ ...truth, checks: { ...truth.checks, [verdict]: 7 } }))];
    for (const said of lies) {
      forge(dir, ledger.events, (event) => (event.type === "session.ended" ? { data: { ...event.data, counts: said } } : {}));
      refuses("corrupt", () => Ledger.read(dir), /counts/);
    }
  });
});
