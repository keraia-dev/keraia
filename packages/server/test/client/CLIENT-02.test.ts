// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Copies, type View } from "../../src/client/copies.ts";
import type { Reply } from "../../src/client/wire.ts";
import type { LedgerEvent } from "../../src/contract/index.ts";
import { ManualClock } from "../support/seams.ts";
import { CLAIM, affected, claimWith, example, pathOf, scripted } from "./scripted.ts";
import { follow, sleep } from "./support.ts";

/** The label at each position: three changes, of which one is for the better. */
const LABELS = ["verified", "unverified", "rejected", "verified"] as const;
const LAST = LABELS.length - 1;

function* orders<T>(items: readonly T[], fits: (done: readonly T[], next: T) => boolean, done: readonly T[] = []): Generator<readonly T[]> {
  if (done.length === items.length) return yield done;
  for (const next of items) if (!done.includes(next) && fits(done, next)) yield* orders(items, fits, [...done, next]);
}
const cursor = (seq: number) => `${seq}.0000000000000000`;
const answerAt = (seq: number): Reply => ({ kind: "answer", status: 200, headers: new Headers(), body: { ...claimWith(LABELS[seq]!), cursor: cursor(seq) } });

describe("CLIENT-02", () => {
  test("CLIENT-02 whatever the order of three label changes and four answers, the label is that of the newest of them", async () => {
    const steps = ["event 1", "event 2", "event 3", "answer 0", "answer 1", "answer 2", "answer 3"];
    let count = 0;
    // The events come in the order of the ledger. The answers come whenever they want.
    for (const order of orders(steps, (done, next) => !next.startsWith("event") || Number(next.at(-1)) === done.filter((step) => step.startsWith("event")).length + 1)) {
      count++;
      const clock = new ManualClock();
      let position = 0;
      const questions: ((reply: Reply) => void)[] = [];
      const copies = new Copies({ clock, isConnected: () => true, position: () => cursor(position), changed() {}, query: () => new Promise((resolve) => { questions.push(resolve); }) });
      copies.caughtUp();
      const views = LABELS.map(() => copies.open("getClaim", { claim: CLAIM }));
      const first = questions.splice(0);
      let newest = -1;
      for (const step of order) {
        const seq = Number(step.at(-1));
        if (step.startsWith("event")) {
          position = seq;
          copies.event({ seq, type: "check.recorded", data: {}, affected: affected(LABELS[seq]!) } as unknown as LedgerEvent, true);
        } else {
          first[seq]!(answerAt(seq));
          await Promise.resolve();
          await Promise.resolve();
        }
        const what = `${order.join(", ")}; after ${step}`;
        // An answer that is older than a change is dropped.
        if (seq < newest && step.startsWith("answer") && LABELS[seq] !== LABELS[newest]) assert.equal(views[seq]!.body, undefined, what);
        newest = Math.max(newest, seq);
        assert.equal(copies.label(CLAIM)!.label, LABELS[newest], what);
        // A copy with another label is marked as one that may be wrong.
        for (const view of views as View<"getClaim">[]) if (view.body && view.body.label !== LABELS[newest]) assert.ok(view.isOutdated, what);
      }
      // What was overtaken is asked for again.
      for (let round = 0; round < 3; round++) {
        clock.advance(100);
        for (const answer of questions.splice(0)) answer(answerAt(LAST));
        await new Promise((resolve) => { setImmediate(resolve); });
      }
      for (const view of views) assert.deepEqual([(view as View<"getClaim">).body!.label, view.isOutdated], [LABELS[LAST], false], order.join(", "));
    }
    assert.equal(count, 840);
  });

  test("CLIENT-02 the same over a socket: the answer of position 0 arrives last and is asked for again", async () => {
    for (const order of orders([0, 1, 2], () => true)) {
      const server = await scripted();
      let label: string = LABELS[0];
      server.bodies.set(pathOf(CLAIM), () => claimWith(label));
      server.bodies.set("/v1/claims", () => ({ items: [claimWith(label)], page: { next: null }, total: 1 }));
      server.bodies.set("/v1/queue", () => ({ ...example("listQueue", "queue"), items: [{ ...example("listQueue", "queue")["items"][0], claim: claimWith(label) }] }));
      const seen = follow(server.root);
      const { client } = seen;
      await seen.live();
      const held = [pathOf(CLAIM), "/v1/claims", "/v1/queue"].map((path) => server.hold(path));
      const views: View[] = [];
      const open = [() => client.view("getClaim", { claim: CLAIM }), () => client.view("listClaims"), () => client.view("listQueue")];
      for (const [index, view] of open.entries()) {
        views.push(view());
        await seen.until("the question", () => held[index]!.waiting.length === 1);
        label = LABELS[index + 1]!;
        server.record("check.recorded", { code: "D-RETRACT", verdict: "fail" }, { affected: affected(label) });
        await seen.until("the event", () => client.label(CLAIM)?.label === label);
      }
      // Now every answer is older than the newest event.
      for (const index of order) {
        held[index]!.stop();
        held[index]!.waiting[0]!();
        await sleep(5);
        assert.equal(client.label(CLAIM)!.label, LABELS[LAST]);
        assert.ok(views[index]!.isOutdated || views[index]!.body!.cursor === server.head);
      }
      await seen.until("every copy", () => views.every((view) => !view.isOutdated && view.body!.cursor === server.head));
      client.close();
    }
  });

  test("CLIENT-02 the answer to a command proves that it was recorded, and says nothing about a label", async () => {
    const server = await scripted();
    server.bodies.set(pathOf(CLAIM), () => claimWith("rejected"));
    const old = server.head;
    server.record("check.recorded", { code: "D-RETRACT", verdict: "fail" });
    server.answers.set(pathOf(CLAIM), ({ method }) => (method === "PATCH" ? { body: { changed: true, cursor: old, claim: claimWith("verified"), affected: affected("verified") }, headers: { "Idempotency-Replayed": "true" } } : undefined));
    const seen = follow(server.root);
    await seen.live();
    const claim = seen.client.view("getClaim", { claim: CLAIM });
    await seen.until("the claim", () => !claim.isOutdated);
    const made = await seen.client.send("editClaim", { params: { claim: CLAIM }, key: "a-key-of-last-week-0001" });
    assert.ok(made.state === "done" && made.replayed && made.cursor === old);
    assert.deepEqual([claim.body!.label, seen.client.label(CLAIM)!.label], ["rejected", "rejected"]);
  });

  test("CLIENT-02 a label of a later version of the server counts as unverified", async () => {
    const server = await scripted();
    server.bodies.set(pathOf(CLAIM), () => claimWith("certified", { by: "X" }));
    const seen = follow(server.root);
    const claim = seen.client.view("getClaim", { claim: CLAIM });
    await seen.live();
    await seen.until("the claim", () => claim.body !== undefined);
    assert.deepEqual(seen.client.label(CLAIM), { claim: CLAIM, version: 1, label: "unverified", isOutdated: false });
  });
});
