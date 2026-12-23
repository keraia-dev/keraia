// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { cursorOf } from "../../src/ports/index.ts";
import { copyOf, isTrue, newReview } from "../audit/support.ts";
import { ended, eventsOf, serveReview, settled } from "./support.ts";

const LONG = { timeout: 120_000 };
const body = { document: "review" };

describe("JOB-02 the start of a paid job leaves no trace", () => {
  test("JOB-02 the acceptance of a gate is recorded with its key before anything is asked of a model, and its audit is a job as well", async () => {
    const { root } = newReview({ claims: 3, submitted: true });
    const server = await serveReview(root);
    const key = randomUUID();
    const { job } = (await server.client.call("startRelease", { body, key })).ok();
    assert.equal((await ended(server, job.job)).state, "succeeded");
    const [started] = eventsOf(server, "release.started");
    const [asked] = eventsOf(server, "model.requested");
    assert.deepEqual([started!.id, started!.command?.key], [job.job, key]);
    assert.ok(started!.seq < asked!.seq);
    const [audit] = eventsOf(server, "audit.started");
    const part = (await server.client.call("getJob", { params: { job: audit!.id } })).ok();
    assert.deepEqual([part.kind, part.state, part.result!.audit!.trigger], ["audit", "succeeded", "release_gate"]);
  });

  for (const [when, calls] of [["right after the answer", 0], ["after the third paid call", 3]] as const) {
    test(`JOB-02 killed ${when}: the key returns the interrupted gate and starts nothing, and a new one asks only what is missing`, LONG, async () => {
      const { root, claims } = newReview({ claims: 5, submitted: true, policy: { probes: { min: 0, fraction: "0" } } });
      const first = await serveReview(root);
      const [key, seen] = [randomUUID(), cursorOf(first.records.history.head)];
      const held = first.seams.steps.hold("job.started");
      const { job, release } = (await first.client.call("startRelease", { body, key, seen })).ok();
      await held.reached;
      let copy = calls === 0 ? copyOf(root) : undefined;
      // A verdict stands with the end of the call that gave it.
      first.records.writer.onDurable(() => { if (calls > 0 && eventsOf(first, "check.recorded").filter(({ actor }) => actor.kind === "model").length === calls) copy ??= copyOf(root); });
      held.release();
      await ended(first, job.job);

      const second = await serveReview(copy!);
      const old = await second.client.call("startRelease", { body, key, seen });
      assert.deepEqual([old.status, old.headers.get("idempotency-replayed")], [202, "true"]);
      const again = old.ok();
      assert.deepEqual([again.release, again.job.job, again.job.kind, again.job.state], [release, job.job, "release_gate", "interrupted"]);
      assert.deepEqual((await second.client.call("getJob", { params: { job: job.job } })).ok(), again.job);
      await settled();
      assert.deepEqual([second.models.asked("judge").length, eventsOf(second, "release.started").length], [0, 1]);

      const next = (await second.client.call("startRelease", { body })).ok();
      assert.notEqual(next.job.job, job.job);
      assert.equal((await ended(second, next.job.job)).state, "succeeded");
      assert.equal(second.models.asked("judge").filter(isTrue).length, claims.length - calls);
    });
  }
});
