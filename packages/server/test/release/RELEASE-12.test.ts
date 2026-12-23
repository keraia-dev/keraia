// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `releaseView` reads a signed release from the present state; the state of a document asks whether there is a
// signature and not whether it is about this text.

import assert from "node:assert/strict";
import { test } from "node:test";
import { files } from "../build/support.ts";
import { statementFor } from "../audit/support.ts";
import { CHANGES, unread } from "./changes.ts";
import { DOCUMENT, LONG, type Room, copyOf, newDocument, open, policyText, writePolicy } from "./support.ts";

const POLICY = { human: { sample_size: 1 } };
const documentOf = async (room: Room) => (await room.client.call("getDocument", { params: { document: DOCUMENT } })).ok();

test("RELEASE-12 after an edit the document is a draft again, and its release goes on showing what was signed", LONG, async (t) => {
  const review = newDocument({ policy: POLICY });
  const first = await open(review);
  const ready = await first.ready();
  (await first.sign(ready)).ok();
  await first.ended(first.events("release.signed")[0]!.id);
  const [signed, document, published] = [await first.show(ready.release), await documentOf(first), files(review.root)];
  assert.deepEqual([document.state, document.release?.state, document.release?.documentHash === document.documentHash, document.output.state, document.output.profile], ["released", "signed", true, "current", "release"]);
  assert.deepEqual([signed.statement, signed.files, signed.report, signed.sample, signed.title], [ready.statement, ready.files, ready.report, ready.sample, ready.title]);
  await first.stop();

  for (const { name, make, reason, sameHash } of CHANGES) await t.test(name, LONG, async () => {
    const root = copyOf(review.root);
    const room = await open({ root }, { at: Date.UTC(2026, 11, 7) });
    assert.deepEqual({ ...await room.show(ready.release), cursor: "" }, { ...signed, cursor: "" });
    await make(room, { ...review, root, claims: unread(room, review) });
    const same = async (now: Room) => {
      const [shown, present] = [await now.show(ready.release), await documentOf(now)];
      assert.deepEqual({ ...shown, notices: [], cursor: "" }, { ...signed, cursor: "" });
      assert.equal(shown.notices.length, name.includes("retraction") ? 1 : 0);
      // The mark is on the text that was signed, and on no other.
      // A rejected or a retracted claim leaves the text, and the hash of the document does not show it.
      assert.equal(present.release?.documentHash === present.documentHash, sameHash === true);
      assert.equal(present.state, sameHash && !["decision_changed", "check_changed"].includes(reason) ? "released" : "draft");
      assert.equal(present.release?.documentHash, ready.documentHash);
      assert.deepEqual(files(root), published);
    };
    await same(room);
    await room.stop();
    // A server does not start with half a policy. Whoever corrects the file finds the release as it was.
    if (name.includes("cut off")) writePolicy(root, policyText(POLICY));
    await same(await open({ root }, { at: Date.UTC(2026, 11, 8) }));
  });
});

test("RELEASE-12 the next release of the document has an ID of its own, and both can be read", LONG, async () => {
  const review = newDocument();
  const room = await open(review);
  const one = await room.ready();
  (await room.sign(one)).ok();
  await room.ended(room.events("release.signed")[0]!.id);
  const signed = await room.show(one.release);
  await room.revise(review.claims[1]!, `${statementFor(1)} on every question [[${review.evidence[1]!}]].`);
  const two = await room.ready();
  assert.notEqual(two.release, one.release);
  assert.deepEqual({ ...await room.show(one.release), cursor: "" }, { ...signed, cursor: "" });
  assert.equal((await documentOf(room)).release?.release, two.release);
  (await room.sign(two)).ok();
  assert.deepEqual(await room.verified(two.release), []);
  assert.deepEqual({ ...await room.show(one.release), cursor: "" }, { ...signed, cursor: "" });
});
