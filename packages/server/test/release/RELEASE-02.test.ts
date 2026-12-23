// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `sign` compares the hash of the document alone, or takes the basis without computing it again, or
// `basisOf` leaves out the decisions.

import assert from "node:assert/strict";
import { test } from "node:test";
import { basisOf, releasesState, statementOf } from "@keraia/host";
import { BlobStore, sha256 } from "@keraia/kernel/core";
import { readFrom } from "@keraia/kernel/document";
import { projectPaths } from "@keraia/kernel/project";
import type { Sha256 } from "@keraia/schema";
import { read } from "../build/support.ts";
import { answerTo } from "../review/support.ts";
import { CHANGES, unread } from "./changes.ts";
import { LONG, copyOf, newDocument, open } from "./support.ts";

test("RELEASE-02 after any change the old values sign nothing, although some of them leave the hash of the document as it was", LONG, async (t) => {
  const review = newDocument({ policy: { human: { sample_size: 1 } } });
  const first = await open(review);
  const shown = await first.ready();
  await first.stop();
  for (const { name, make, reason, sameHash } of CHANGES) await t.test(name, LONG, async () => {
    const root = copyOf(review.root);
    const room = await open({ root }, { at: Date.UTC(2026, 11, 5, 12) });
    await make(room, { ...review, root, claims: unread(room, review) });
    const { documentHash } = (await room.client.call("getDocument", { params: { document: "review" } })).ok();
    assert.equal(documentHash === shown.documentHash, sameHash === true);
    const before = room.last.seq;
    assert.deepEqual((await room.sign(shown)).refused("release_stale").details, { staleReason: reason });
    assert.deepEqual(room.after(before), []);
  });
});

test("RELEASE-02 only the full values of this release sign it", LONG, async () => {
  const room = await open(newDocument());
  const shown = await room.ready();
  const before = room.last.seq;
  const other = sha256("another state");
  assert.deepEqual((await room.sign({ ...shown, documentHash: other })).refused("release_stale").details, { staleReason: "document_changed" });
  assert.deepEqual((await room.sign({ ...shown, basis: other })).refused("release_stale").details, { staleReason: "decision_changed" });
  // What the person has typed proves nothing.
  (await room.sign({ ...shown, basis: shown.basis!.slice(0, 15) as Sha256 })).refused("invalid_request");
  (await room.sign({ ...shown, release: shown.statement.signed[0]!.claim })).refused("not_found");
  assert.deepEqual(room.after(before), []);
  assert.equal((await room.sign(shown)).status, 200);
});

test("RELEASE-02 a basis from before a decision that the gate has judged since does not sign what came after it", LONG, async () => {
  const review = newDocument({ policy: { human: { sample_size: 1 } } });
  const room = await open(review);
  const old = await room.ready();
  await room.decide(unread(room, review)[0]!.id, "reject");
  const now = await room.ready();
  assert.deepEqual([now.release, now.documentHash, now.statement.rejected.length], [old.release, old.documentHash, 1]);
  assert.deepEqual((await room.sign(old)).refused("release_stale").details, { staleReason: "decision_changed" });
  assert.equal((await room.sign(now)).status, 200);
  assert.deepEqual(await room.verified(now.release), []);
});

test("RELEASE-02 the basis covers each decision, also one that leaves every list of the statement as it was", LONG, async () => {
  const review = newDocument({ policy: { human: { sample_size: 1 } } });
  const room = await open(review);
  const { release } = await room.ready();
  const claim = unread(room, review)[0]!.id;
  // Of the same run of the gate, so that neither the ID of its build nor the rules for a stale gate can be what differs.
  const now = () => {
    const read = readFrom(new BlobStore(projectPaths(room.root).blobs));
    return room.core.journal.read((state) => {
      const record = state.of(releasesState).releases.get(release)!;
      return { basis: basisOf(state, record, read), statement: statementOf(state, record, read) };
    });
  };
  const states = [now()];
  await room.decide(claim, "reject");
  states.push(now());
  for (const kind of ["sign", "reject"] as const) {
    const shown = (await room.client.call("getClaim", { params: { claim } })).ok();
    (await room.client.call("recordDecisions", { body: { decisions: [answerTo(shown, kind, { replaces: shown.decision!.event })] } })).ok();
    states.push(now());
  }
  assert.deepEqual(states[3]!.statement, states[1]!.statement);
  assert.equal(new Set(states.map(({ basis }) => basis)).size, 4);
});

test("RELEASE-02 before the gate is through, and after a signature, nothing can be signed", LONG, async () => {
  const room = await open(newDocument());
  const step = room.seams.steps.hold("gate.built");
  const { release, job } = await room.startGate();
  await room.pass(step.reached);
  const running = await room.show(release);
  assert.deepEqual([running.state, running.obligations, running.files, running.sample?.reviewed, running.basis, running.title], ["running", [], [], 0, undefined, undefined]);
  (await room.sign(running)).refused("release_not_ready");
  step.release();
  await room.ended(job.job);
  const blocked = await room.show(release);
  assert.equal(blocked.state, "blocked");
  (await room.sign(blocked)).refused("release_not_ready");
  const shown = await room.ready();
  assert.equal((await room.sign(shown)).status, 200);
  (await room.sign(shown)).refused("release_already_signed");
  assert.equal(room.events("release.signed").length, 1);
});

test("RELEASE-02 the title that is shown is the one that the files print", LONG, async (t) => {
  for (const { name, title, printed } of [
    { name: "a plain title", title: "Retrieval and factuality", printed: "Retrieval and factuality" },
    { name: "a title that looks like a citation", title: "As Smith et al. (2020) have shown [3]", printed: "review" },
  ]) await t.test(name, LONG, async () => {
    const room = await open(newDocument({ title }));
    const shown = await room.ready();
    assert.equal(shown.title, printed);
    (await room.sign(shown)).ok();
    await room.ended(room.events("release.signed")[0]!.id);
    assert.ok(read(room.root, "review.tex").includes(`\\title{${printed}}`), read(room.root, "review.tex").slice(0, 2_000));
  });
});
