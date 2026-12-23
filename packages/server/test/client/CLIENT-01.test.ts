// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { APPROVALS } from "../../src/client/sending.ts";
import { retractionCheck } from "../read/events.ts";
import { DENSE, mixedDocument, serve } from "../read/support.ts";
import { CLAIM, affected, claimWith, example, pathOf, scripted } from "./scripted.ts";
import { follow, meanwhile } from "./support.ts";

describe("CLIENT-01", () => {
  test("CLIENT-01 between `behind` and `caught_up` every copy is out of date, no approval leaves and nobody is asked; then it is read again", async () => {
    const server = await scripted();
    let label = "verified";
    server.bodies.set(pathOf(CLAIM), () => claimWith(label));
    const session = example("getSession", "sessionAwaitingPlan");
    server.bodies.set(`/v1/sessions/${session["session"]}`, () => session);
    const seen = follow(server.root);
    const { client } = seen;
    const claim = client.view("getClaim", { claim: CLAIM });
    await seen.live();
    await seen.until("the claim", () => !claim.isOutdated);
    assert.deepEqual([claim.body!.label, client.label(CLAIM)!.label, client.label(CLAIM)!.isOutdated], ["verified", "verified", false]);

    const stream = server.streams[0]!;
    server.behind(stream);
    await seen.until("behind", () => client.phase === "behind");
    assert.deepEqual([claim.isOutdated, client.label(CLAIM)!.isOutdated], [true, true], "before a single event has come");
    // From the file: a failed check that says nothing about its claim, and a session that waits for a person.
    const from = server.ledger.length;
    server.record("check.recorded", { code: "D-RETRACT", verdict: "fail" });
    server.record("session.paused", { reason: "plan_confirmation" }, { session: session["session"] });
    label = "rejected";
    server.present = [{ event: "session", data: { session: session["session"], document: session["document"], state: "paused", pausedFor: "plan_confirmation" } }];
    const reads = server.count(pathOf(CLAIM));
    server.history(stream, from);
    await seen.until("both events", () => seen.events.length === 2);
    await meanwhile(seen.clock, 50, 100);

    assert.deepEqual(seen.events.map(({ isNow }) => isNow), [false, false]);
    assert.deepEqual([claim.isOutdated, client.label(CLAIM)!.isOutdated], [true, true], "a label that may be wrong is marked as such");
    for (const approval of APPROVALS) assert.deepEqual(await client.send(approval), { state: "not_recorded", error: client.blocks(approval) });
    assert.equal(server.asked.some(({ method }) => method === "POST"), false);
    assert.deepEqual([seen.asked, server.count(pathOf(CLAIM))], [[], reads]);

    server.caughtUp(stream);
    await seen.until("the new label", () => !claim.isOutdated);
    assert.deepEqual([claim.body!.label, client.label(CLAIM)!.label, client.label(CLAIM)!.isOutdated], ["rejected", "rejected", false]);
    await seen.until("the question", () => seen.asked.length === 1);
    assert.equal(client.blocks("recordDecisions"), undefined);
  });

  test("CLIENT-01 a live event without `affected` says that no label has changed; one with it changes the label at once", async () => {
    const server = await scripted();
    server.bodies.set(pathOf(CLAIM), () => claimWith("verified"));
    const seen = follow(server.root);
    const claim = seen.client.view("getClaim", { claim: CLAIM });
    await seen.live();
    await seen.until("the claim", () => !claim.isOutdated);
    server.record("handle.issued", { handle: "q:00009", kind: "search" });
    await seen.until("the event", () => seen.events.length === 1);
    assert.deepEqual([claim.isOutdated, seen.client.label(CLAIM)!.isOutdated], [false, false]);

    server.answers.set(pathOf(CLAIM), () => new Promise(() => {}));
    server.record("check.recorded", { code: "D-RETRACT", verdict: "fail" }, { affected: affected("rejected") });
    await seen.until("the second event", () => seen.events.length === 2);
    assert.deepEqual([claim.isOutdated, seen.client.label(CLAIM)], [true, { claim: CLAIM, version: 1, label: "rejected", isOutdated: false }]);
  });

  test("CLIENT-01 the server: a burst pushes the connection out of the buffer, and in it the source of a verified claim is retracted", async () => {
    const { desk, paraphrase, idOf } = mixedDocument();
    const id = idOf(paraphrase);
    const server = await serve(desk, { limits: { bufferedFrames: 4 } });
    const seen = follow(server.root);
    const { client } = seen;
    await seen.live();
    const [claim, text] = [client.view("getClaim", { claim: id }), client.view("renderDocument", { document: "review", view: "terminal" })];
    await seen.until("both", () => !claim.isOutdated && !text.isOutdated);
    assert.equal(claim.body!.label, "verified");

    const join = server.seams.steps.hold("stream.replayed");
    await server.record(...Array.from({ length: 8 }, (_, index) => retractionCheck(desk, DENSE, index === 7 ? { reason: "retracted" } : {})));
    await join.reached;
    await seen.until("every event", () => seen.events.length === 8);
    assert.equal(client.phase, "behind");
    assert.deepEqual([claim.isOutdated, text.isOutdated, client.label(id)!.isOutdated], [true, true, true]);
    assert.equal(client.blocks("recordDecisions")!.code, "catching_up");

    join.release();
    await seen.until("both again", () => !claim.isOutdated && !text.isOutdated);
    assert.deepEqual([claim.body!.label, client.label(id)!.label], ["rejected", "rejected"]);
  });
});
