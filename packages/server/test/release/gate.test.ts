// SPDX-License-Identifier: AGPL-3.0-only

// What the cases of other modules say about a gate: how it ends when it is broken off, when its audit is, and when the
// document has nothing to release.

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { projectPaths } from "@keraia/kernel/project";
import { PERSON } from "../../../kernel/test/document/support/desk.ts";
import { NONE, isMoved, isTrue, rejected, statementFor, supported, verifiers } from "../audit/support.ts";
import { DOCUMENT, LONG, type Room, copyOf, newDocument, open } from "./support.ts";

test("JOB-02 a gate that is killed after any of its events is interrupted, keeps its release, and the next run pays only for what is missing", { timeout: 600_000 }, async (t) => {
  const review = newDocument({ claims: 3 });
  const room = await open(review);
  const copies: { root: string; last: string }[] = [];
  room.records.writer.onDurable(({ events }) => { if (room.events("release.started").length > 0) copies.push({ root: copyOf(room.root), last: events.at(-1)!.type }); });
  const whole = await room.gate();
  const questions = room.models.asked("judge").length;
  // The last copy has the end of the gate.
  const cut = copies.slice(0, -1).filter(({ last }, i, all) => i === 0 || last !== all[i - 1]!.last || i === all.length - 1);
  assert.ok(cut.length > 5, JSON.stringify(copies.map(({ last }) => last)));
  for (const { root, last } of cut) await t.test(`killed after ${last}`, LONG, async () => {
    const next = await open({ root }, { at: Date.UTC(2026, 11, 5, 11) });
    const before = next.events("check.recorded").filter(({ data }) => data.code === "M-SUPPORT-AUDIT").length;
    assert.equal((await next.show(whole.release)).state, "interrupted");
    assert.deepEqual(next.after(next.last.seq), []);
    const shown = await next.gate();
    assert.deepEqual([shown.release, shown.state], [whole.release, "blocked"]);
    assert.deepEqual(shown.sample!.claims.length, whole.sample!.claims.length);
    // Of the sentences only those are asked about that have no verdict yet.
    assert.ok(next.models.asked("judge").length <= questions);
    assert.equal(next.events("check.recorded").filter(({ data }) => data.code === "M-SUPPORT-AUDIT").length, 3);
    assert.ok(before <= 3);
    const ready = await next.ready();
    (await next.sign(ready)).ok();
    assert.deepEqual(await next.verified(ready.release), []);
  });
});

test("JOB-03 a person cancels the audit of a gate: the gate ends and says that the audit is missing", LONG, async () => {
  const held = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  const room = await open(newDocument(), { models: verifiers({ gate: () => { asked.resolve(); return held.promise; } }) });
  const { release, job } = await room.startGate();
  await room.pass(asked.promise);
  const { items } = (await room.client.call("listJobs")).ok();
  const { job: part } = items.find(({ kind }) => kind === "audit")!;
  (await room.client.call("cancelJob", { params: { job: part } })).ok();
  held.resolve();
  assert.equal(await room.ended(job.job), "succeeded");
  const shown = await room.show(release);
  assert.deepEqual([shown.state, shown.obligations.filter(({ code }) => code !== "pending_check" && code !== "unsigned_authorial").map(({ code, count, resolve }) => [code, count, resolve]), shown.sample], ["blocked", [["audit_missing", 3, "rerun"]], null]);
});

test("AUDIT-16 a document of which nothing would be printed has no release", LONG, async (t) => {
  const start = (room: Room) => room.client.call("startRelease", { body: { document: DOCUMENT } });
  await t.test("it was never handed in", LONG, async () => {
    const room = await open(newDocument({ submitted: false }));
    (await start(room)).refused("nothing_submitted");
    assert.equal(room.events("release.started").length, 0);
  });
  await t.test("every sentence was taken out", LONG, async () => {
    const review = newDocument({ claims: 2 });
    const room = await open(review);
    for (const { id } of review.claims) await room.decide(id, "reject");
    const shown = await room.gate();
    // No decision helps here. Somebody has to write.
    assert.deepEqual([shown.state, shown.obligations.filter(({ code }) => code === "document_empty").map(({ resolve }) => resolve), shown.sample], ["blocked", ["write"], null]);
    assert.deepEqual([shown.report.residual.bound, shown.report.probes.rate ?? null], [null, null]);
    await room.settle(shown);
    const again = await room.gate();
    assert.deepEqual([again.state, again.obligations.map(({ code }) => code)], ["blocked", ["document_empty"]]);
    (await room.sign(again)).refused("release_not_ready");
    await room.write([`${statementFor(1)} [[${review.evidence[1]!}]].`]);
    assert.ok(!(await room.gate()).obligations.some(({ code }) => code === "document_empty"));
  });
  await t.test("the auditor rejects every sentence during the gate", LONG, async () => {
    const room = await open(newDocument(), { models: verifiers({ judge: () => rejected() }) });
    const shown = await room.gate();
    assert.deepEqual([shown.state, shown.obligations.some(({ code }) => code === "document_empty")], ["blocked", true]);
    (await room.sign(shown)).refused("release_not_ready");
  });
  await t.test("there is no such document", LONG, async () => {
    const room = await open(newDocument());
    (await room.client.call("startRelease", { body: { document: "another" } })).refused("not_found");
    (await room.client.call("getRelease", { params: { release: "01KE0000000000000000000001" } })).refused("not_found");
  });
});

test("AUDIT-10 an auditor who notices too little is an obligation that a person can accept, with the numbers in the statement", LONG, async () => {
  const room = await open(newDocument({ claims: 6, policy: { human: { sample_size: 2 } } }), { models: verifiers({ judge: (question) => (isTrue(question) || isMoved(question) ? supported(question) : rejected()) }) });
  const shown = await room.gate();
  const weak = shown.obligations.find(({ code }) => code === "weak_auditor");
  assert.ok(weak, JSON.stringify([shown.obligations, shown.report.probes]));
  assert.deepEqual([weak.resolve, weak.probes!.caught < weak.probes!.total], ["acknowledge", true]);
  const ready = await room.ready();
  assert.deepEqual(ready.statement.acknowledged.map(({ obligation, decision }) => [obligation.code, obligation.probes, decision.reason]), [["weak_auditor", weak.probes, "I have read all of it."]]);
  (await room.sign(ready)).ok();
  assert.deepEqual(await room.verified(ready.release), []);
});

test("AUDIT-14 without an auditor every paraphrase waits for a person, and nothing is drawn", LONG, async () => {
  const room = await open(newDocument({ auditor: NONE }));
  const shown = await room.gate();
  assert.deepEqual([shown.state, new Set(shown.obligations.map(({ code }) => code)), shown.sample, shown.report.relation], ["blocked", new Set(["unverified_claim", "unsigned_authorial"]), null, "none"]);
  const ready = await room.ready();
  // Three paraphrases, and the title of the section, which waits for a signature with or without an auditor.
  assert.equal(ready.statement.signed.length + ready.statement.acceptedUnverified.length, 3 + 1);
});

test("READ-14 a text that is missing stops the gate, and no release rests on what nobody can read", LONG, async () => {
  const review = newDocument();
  const room = await open(review);
  const { content, source } = room.events("snapshot.stored")[0]!.data;
  assert.equal(source, "doi:10.1000/p0");
  const text = room.events("snapshot.extracted").map(({ data }) => data).find((data) => data.outcome === "ok" && data.snapshot === content.sha256)!;
  const hash = (text as { text: { sha256: string } }).text.sha256.slice(7);
  rmSync(join(projectPaths(room.root).blobs, "sha256", hash.slice(0, 2), hash), { force: true });
  const { release, job } = await room.startGate();
  await room.ended(job.job);
  const shown = await room.show(release).catch((error: unknown) => String(error));
  assert.ok(typeof shown !== "string", shown as string);
  assert.notEqual(shown.state, "ready");
});

test("RUN-29 where the policy wants a signature under the plan, the gate names the plan, and a decision on it is enough", LONG, async () => {
  const review = newDocument({ policy: { human: { sign_plan: true } } });
  const room = await open(review);
  const { plan } = room.events("plan.recorded")[0]!.data;
  const shown = await room.gate();
  assert.deepEqual(shown.obligations.filter(({ code }) => code === "unsigned_plan").map(({ plan, claim, resolve }) => [plan, claim, resolve]), [[plan, undefined, "decide"]]);
  room.act({ type: "human.decided", actor: PERSON, session: review.session, data: { decision: "sign_plan", plan } });
  const ready = await room.ready();
  assert.equal(ready.statement.signedPlan?.plan, plan);
  (await room.sign(ready)).ok();
  assert.deepEqual(await room.verified(ready.release), []);
});
