// SPDX-License-Identifier: AGPL-3.0-only

// Mutation: `decisionsOn` looks a decision up by the claim alone (kernel, view.ts), or the queue keeps its items by the
// claim alone (host, queue/items.ts). Then a version is shown with what was said about another one.

import assert from "node:assert/strict";
import { test } from "node:test";
import { writeSection } from "@keraia/kernel/document";
import type { Slug } from "@keraia/schema";
import { MODEL, mixedDocument } from "../read/support.ts";
import { ANCHOR, DENSE, LONG, type Room, agree, answerTo, audit, checkOf, labelOf, newId, open, refusal } from "./support.ts";

/** Nothing was ever said about this version, and somebody has to look at it. */
async function isFresh(room: Room, claim: string, version: number, item: string, label = "pending") {
  for (const now of [room, await room.crash()]) {
    const shown = await now.read(claim);
    assert.deepEqual([shown.version, shown.label, shown.decision, shown.vector.auditor?.check], [version, label, null, undefined]);
    assert.notEqual(shown.by, "H");
    await now.settled();
    assert.deepEqual(await now.queueOf(claim), item === "" ? [] : [item]);
    await agree(now);
    if (now !== room) await now.stop();
  }
  return room.read(claim);
}

test("REVIEW-05 no signature follows a paraphrase to another version or claim, and its verdict comes back only with the very same words", LONG, async () => {
  const { desk, open: handle, evidence, idOf, session } = mixedDocument();
  const claim = idOf(handle);
  const room = await open(desk);
  const words = (await room.read(claim)).cm;
  await room.submit(session);
  const [verdict] = await audit(room, session, [{ claim, version: 1, verdict: "fail" }]);
  assert.deepEqual(await room.queueOf(claim), ["auditor_rejected"]);
  const first = await room.read(claim);
  /** Whoever writes the rejected words again has asked nothing new, and nobody has signed them there. */
  const isRejected = async (claim: string, version: number) => {
    const shown = await room.read(claim);
    assert.deepEqual([shown.version, labelOf(shown), shown.decision, shown.vector.auditor?.check], [version, "rejected M not_supported", null, verdict]);
    assert.deepEqual(await room.queueOf(claim), ["auditor_rejected"]);
    await agree(room);
  };
  (await room.decide(answerTo(first, "sign"))).ok();
  assert.equal(labelOf(await room.read(claim)), "verified H");
  assert.deepEqual(await room.queueOf(claim), []);

  assert.ok((await room.revise(session, handle, `It wins somewhere else [[${evidence}]].`)).recorded);
  // Until the document is handed in again, the next version is still the agent's business.
  assert.deepEqual(await room.queueOf(claim), []);
  await room.submit(session);
  await isFresh(room, claim, 2, "");
  // A client that still shows the first version signs once more.
  for (const kind of ["sign", "reject"] as const) assert.equal(refusal(await room.decide(answerTo(first, kind)), "decision_conflict").conflicts![0]!.code, "version_conflict");
  // A verdict about the first one that comes late changes nothing here.
  await audit(room, session, [{ claim, version: 1, verdict: "pass" }]);
  await isFresh(room, claim, 2, "");

  assert.ok((await room.revise(session, handle, words)).recorded);
  await room.submit(session);
  await isRejected(claim, 3);

  // The section is written anew with the same words.
  const { section } = await room.read(claim);
  const lines = (await room.client.call("listClaims", { params: { document: "review" } })).ok().items.filter((item) => item.section === section && item.slot === "body" && item.state !== "retracted");
  const texts = await Promise.all(lines.map(async (line) => (await room.read(line.claim)).cm));
  const { value } = await room.core.journal.record((tx) => writeSection(tx.kernel, { session, actor: MODEL, section: section as Slug, title: "Results", body: texts.join("\n"), mode: "replace" }));
  assert.ok(value.recorded, JSON.stringify(value));
  const again = value.lines.find(({ line }) => line === texts.indexOf(words) + 1)!.claim!.claim;
  assert.notEqual(again, claim);
  await room.submit(session);
  await isRejected(again, 1);
  assert.deepEqual(await room.queueOf(claim), []);
  await room.stop();
});

test("REVIEW-05 an override and an acceptance stay with the version they were given to", LONG, async () => {
  const { desk, quote, evidence, idOf, session } = mixedDocument();
  const claim = idOf(quote);
  const room = await open(desk);
  await room.submit(session);
  await room.record(checkOf(DENSE, "D-RETRACT", "offline", newId(), session));
  await room.settled();
  assert.deepEqual(await room.queueOf(claim), ["inconclusive"]);
  (await room.decide(answerTo(await room.read(claim), "override"))).ok();
  assert.equal(labelOf(await room.read(claim)), "verified D");
  (await room.client.call("editClaim", { params: { claim }, body: { version: 1, cm: `{q} [[${evidence} "${ANCHOR}"]].` } })).ok();
  await room.settled();
  await isFresh(room, claim, 2, "inconclusive", "unverified");
  (await room.decide(answerTo(await room.read(claim), "accept_unverified"))).ok();
  assert.equal(labelOf(await room.read(claim)), "accepted_unverified");
  (await room.client.call("editClaim", { params: { claim }, body: { version: 2, cm: `{q} [[${evidence} "${ANCHOR}"]]` } })).ok();
  await room.settled();
  await isFresh(room, claim, 3, "inconclusive", "unverified");
  await room.stop();
});
