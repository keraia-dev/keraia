// SPDX-License-Identifier: AGPL-3.0-only

// Mutation: `judge` and `editClaim` do not compare the version. Then every "the revision first" below records a decision or
// an edit on words the person has not seen.

import assert from "node:assert/strict";
import { test } from "node:test";
import { type Decision, LONG, type Room, answerTo, labelOf, ledgerOf, open, refusal } from "./support.ts";
import { mixedDocument } from "../read/support.ts";

const KINDS = ["sign", "accept_unverified", "override", "reject", "retract", "request_revision"] as const;
/** These need a claim whose source leaves something open. */
const OF_POOR: ReadonlySet<string> = new Set(["accept_unverified", "override"]);

/** A request that waits at the barrier, and the claim it is about. */
async function scene(limits = {}) {
  const document = mixedDocument();
  const { desk, digits, idOf } = document;
  const claim = idOf(digits);
  // Nobody has its text or could ask about it, so it can be accepted and the check can be lifted.
  const [poor] = desk.paper({ id: "doi:10.1000/poor", text: "An abstract that nobody could read in full, and that says the retriever is better.", origin: "registry:abstract", checks: { "D-RETRACT": "offline" } });
  const accepted = desk.line(`The abstract calls it better [[${poor}]].`, { section: "limits", title: "Limits" }).handle!;
  const quoted = idOf(accepted);
  const room = await open(desk, { limits });
  return { ...document, room, claim, accepted, quoted };
}
const OTHER_DIGITS = "We looked at 13 systems.";
const headOf = (room: Room) => ledgerOf(room.root).at(-1)!.hash;

for (const kind of [...KINDS, "edit"] as const) {
  test(`REVIEW-01 ${kind}: whichever of decision and revision is recorded first, no decision lands on a version the person has not seen`, LONG, async () => {
    for (const order of ["revision first", "decision first"] as const) {
      const { room, claim, quoted, accepted, digits, session } = await scene();
      const [id, handle] = OF_POOR.has(kind) ? [quoted, accepted] : [claim, digits];
      const shown = await room.read(id);
      const revised = OF_POOR.has(kind) ? shown.cm.replace("better", "good") : OTHER_DIGITS;
      const send = () => (kind === "edit"
        ? room.client.call("editClaim", { params: { claim: id }, body: { version: 1, cm: "We looked at 14 systems." } })
        : room.client.call("recordDecisions", { body: { decisions: [answerTo(shown, kind)] as Decision[] } }));

      if (order === "revision first") {
        const held = room.seams.steps.hold("decision.before_commit");
        const sent = send();
        await held.reached;
        assert.ok((await room.revise(session, handle, revised)).recorded);
        const head = headOf(room);
        held.release();
        const answer = await sent;
        if (kind === "edit") assert.equal(refusal(answer, "version_conflict").current!.version, 2);
        else {
          const [conflict] = refusal(answer, "decision_conflict").conflicts!;
          assert.deepEqual([conflict!.index, conflict!.code, conflict!.current!.version], [0, "version_conflict", 2]);
        }
        assert.equal(headOf(room), head, "something was recorded");
        assert.equal((await room.read(id)).decision, null);
      } else {
        (await send()).ok();
        if (kind === "retract") {
          // It is gone for good, so there is nothing to revise.
          await assert.rejects(room.revise(session, handle, revised), { code: "retracted" });
          continue;
        }
        assert.ok((await room.revise(session, handle, revised)).recorded);
        const now = await room.read(id);
        assert.equal(now.version, kind === "edit" ? 3 : 2);
        assert.equal(now.decision, null, "the new version was reviewed by nobody");
        assert.notEqual(now.by, "H");
        // An override concerns a check and not the claim, so it is no decision on it. It has to be given again.
        if (kind === "override") assert.ok(now.allowedActions.some(({ decision }) => decision === "override"), "the check is lifted for a version nobody has seen");
        assert.equal(now.versions.find(({ version }) => version === 1)!.decision?.decision, kind === "edit" || kind === "override" ? undefined : kind);
      }
      await room.stop();
    }
  });
}

test("REVIEW-01 the label of a version is the same with and without decisions on other versions", LONG, async () => {
  for (const kind of KINDS.filter((kind) => !OF_POOR.has(kind) && kind !== "retract")) {
    const labels: string[][] = [];
    for (const isDecided of [true, false]) {
      const { room, claim, digits, session } = await scene();
      if (isDecided) (await room.decide(answerTo(await room.read(claim), kind))).ok();
      await room.revise(session, digits, OTHER_DIGITS);
      const now = await room.read(claim);
      labels.push([labelOf(now), ...now.allowedActions.map(({ decision }) => decision)]);
      await room.stop();
    }
    assert.deepEqual(labels[0], labels[1], kind);
  }
});

test("REVIEW-01 a request without a version is refused and none is filled in", LONG, async () => {
  const { room, claim } = await scene();
  const head = headOf(room);
  const { version: _, ...rest } = answerTo(await room.read(claim), "sign") as Extract<Decision, { version: number }>;
  (await room.client.call("recordDecisions", { body: { decisions: [rest as Decision] } })).refused("invalid_request");
  assert.equal(headOf(room), head);
  await room.stop();
});
