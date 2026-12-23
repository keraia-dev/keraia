// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `judge` records what the client saw instead of what the check says (`observed` is a constant), or an
// obligation is found by its code alone. Then the yes to a registry that is down also covers a retraction.

import assert from "node:assert/strict";
import { test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { Obligation, Sha256, Slug } from "@keraia/schema";
import { obligationBasis } from "../../src/ports/index.ts";
import { mixedDocument } from "../read/support.ts";
import { DENSE, LONG, type Room, agree, answerTo, checkOf, labelOf, ledgerOf, newId, open, refusal } from "./support.ts";

test("REVIEW-10 an override given while a registry was down does not hide the retraction that the registry reports later", LONG, async () => {
  const { desk, quote, idOf, session } = mixedDocument();
  const claim = idOf(quote);
  const room = await open(desk);
  await room.record(checkOf(DENSE, "D-RETRACT", "offline", newId(), session));
  await room.submit(session);
  assert.equal(labelOf(await room.read(claim)), "unverified offline");
  (await room.decide(answerTo(await room.read(claim), "override", { reason: "The registry is down." }))).ok();
  const { data } = room.events("human.decided")[0]!;
  assert.deepEqual(data.decision === "override" && data.observed, { verdict: "inconclusive", reason: "offline" });
  assert.equal(labelOf(await room.read(claim)), "verified D");
  assert.deepEqual((await room.queue()).filter(({ kind }) => kind === "source_check"), []);

  // The gate asks again. The same answer changes nothing, although it is another event.
  await room.record(checkOf(DENSE, "D-RETRACT", "offline", newId(), session));
  assert.equal(labelOf(await room.read(claim)), "verified D");
  await room.record(checkOf(DENSE, "D-RETRACT", "retracted", newId(), session));
  await room.settled();
  for (const place of [room, await room.crash()]) {
    const now = await place.read(claim);
    assert.equal(labelOf(now), "rejected D retracted");
    await place.settled();
    const items = (await place.queue()).filter(({ kind }) => kind === "source_check");
    assert.deepEqual(items.map(({ source, priority }) => [source!.source, priority]), [[DENSE, 7]], "nobody hears of the retraction");
    await agree(place);
    // It can be lifted, too, but only by somebody who has seen it.
    (await place.decide(answerTo(now, "override", { reason: "The retraction concerns another part." }))).ok();
    assert.equal(labelOf(await place.read(claim)), "verified D");
    await place.stop();
  }
});

const weak = (caught: number): Obligation => ({ code: "weak_auditor", probes: { caught, total: 20 } });
/** What the gate of RELEASE records. Which obligations there are is its business. */
async function gate(room: Room, session: string, release: string, obligations: Obligation[]): Promise<void> {
  const [ir, build, document] = [await room.core.blobs.store("{}", { class: "public" }), newId(), "review" as Slug];
  const { policy } = room.events("session.started").at(-1)!.data;
  await room.record(
    { type: "release.started", actor: KERNEL_ACTOR, session, data: { release, document } },
    { type: "document.built", actor: KERNEL_ACTOR, session, data: { build, document, branch: session, profile: "release", targets: ["clean"], ir, report: ir, files: [], labels: [], policy, algorithms: {} } },
    { type: "release.gated", actor: KERNEL_ACTOR, session, data: { release, document, ir: ir.sha256, build, outcome: "blocked", obligations } },
  );
}

test("REVIEW-10 an acknowledgement names one finding of the last gate with every number in it, and covers no other rate", LONG, async () => {
  const { desk, session } = mixedDocument();
  const room = await open(desk);
  const release = newId();
  const unsigned: Obligation = { code: "unsigned_inference" };
  await gate(room, session, release, [weak(15), unsigned]);
  const accept = (basis: Sha256, id = release) => room.client.call("recordDecisions", { body: { decisions: [{ decision: "acknowledge", release: id, basis, reason: "I have read every claim." }] } });
  const { results } = (await accept(obligationBasis(weak(15)))).ok();
  assert.deepEqual(results.map(({ decision, claim }) => [decision, claim]), [["acknowledge", undefined]]);
  const { data } = room.events("human.decided").at(-1)!;
  assert.deepEqual(data.decision === "acknowledge" && [data.release, data.obligation, data.reason], [release, weak(15), "I have read every claim."]);

  const head = ledgerOf(room.root).length;
  assert.equal(refusal(await accept(obligationBasis(weak(15))), "decision_conflict").conflicts![0]!.code, "already_decided");
  (await accept(obligationBasis(unsigned))).refused("decision_not_allowed");
  (await accept(obligationBasis(weak(15)), newId())).refused("not_found");
  assert.equal(ledgerOf(room.root).length, head);
  // Another audit finds that this auditor overlooks more than it seemed.
  await gate(room, session, release, [weak(8)]);
  assert.equal(refusal(await accept(obligationBasis(weak(12))), "decision_conflict").conflicts![0]!.code, "basis_changed");
  assert.notEqual(obligationBasis(weak(8)), obligationBasis(weak(15)));
  (await accept(obligationBasis(weak(8)))).ok();
  await room.stop();
});
