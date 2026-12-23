// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import type { LedgerEvent } from "@keraia/schema";
import { cursorOf } from "../../src/ports/index.ts";
import { type Seen, copyOf, isTrue, newReview } from "../audit/support.ts";
import { startProcess } from "../support/process.ts";
import { testSeams } from "../support/seams.ts";
import { type ReviewServer, ended, eventsOf, heldAuditor, scripted, serve, serveReview, settled } from "./support.ts";

const LONG = { timeout: 120_000 };
const DOCUMENT = { params: { document: "review" }, body: {} };
/** Questions about claims as they stand, without probes. */
const billed = ({ models }: ReviewServer): string[] => models.asked("judge").filter(isTrue).map(({ statement }) => statement).toSorted();

describe("JOB-01 a job is started twice, outlives its client, or is cut by a crash", () => {
  test("JOB-01 two clients that start the same audit with different keys get one job and one bill", async () => {
    const { root, claims } = newReview({ claims: 3, submitted: true });
    const auditor = heldAuditor();
    const server = await serveReview(root, auditor);
    const answers = await Promise.all([server.client.call("startAudit", DOCUMENT), server.client.call("startAudit", DOCUMENT)]);
    const [one, two] = answers.map((answer) => answer.ok());
    assert.deepEqual(answers.map(({ status }) => status), [202, 202]);
    assert.deepEqual([one!.changed, two!.changed].toSorted(), [false, true]);
    assert.equal(one!.job.job, two!.job.job);
    assert.equal(answers[1]!.headers.get("location"), `/v1/jobs/${one!.job.job}`);
    auditor.release();
    assert.equal((await ended(server, one!.job.job)).state, "succeeded");
    assert.equal(eventsOf(server, "audit.started").length, 1);
    assert.deepEqual(billed(server), claims.map(({ statement }) => statement).toSorted());
  });

  test("JOB-01 a client that hangs up cancels nothing, and the result is behind GET", async () => {
    const { root } = newReview({ claims: 3, submitted: true });
    const auditor = heldAuditor();
    const server = await serveReview(root, auditor);
    const [answering, hangUp] = [server.seams.steps.hold("respond.before"), new AbortController()];
    const seen = cursorOf(server.records.history.head);
    const lost = server.client.send("POST", "/v1/documents/review/audit", { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Keraia-Seen": seen }, "{}", hangUp.signal);
    await answering.reached;
    hangUp.abort();
    await assert.rejects(lost);
    answering.release();
    await auditor.reached;
    const [listed] = (await server.client.call("listJobs")).ok().items;
    assert.deepEqual([listed!.kind, listed!.state, listed!.document, listed!.cancelRequested], ["audit", "running", "review", false]);
    auditor.release();
    const { state, result } = await ended(server, listed!.job);
    assert.deepEqual([state, result!.audit!.state, result!.audit!.trigger], ["succeeded", "completed", "manual"]);
  });

  /** Where the server dies, counted in what has been recorded or begun by then. */
  const moments: Record<string, { at: { step: string } | { event: LedgerEvent["type"]; count: number }; answered: number }> = {
    "when the audit was accepted": { at: { event: "audit.started", count: 1 }, answered: 0 },
    "when its job begins": { at: { step: "job.started" }, answered: 0 },
    "when its first request has left": { at: { event: "model.requested", count: 1 }, answered: 0 },
    "in the middle": { at: { event: "check.recorded", count: 2 }, answered: 2 },
  };
  for (const [when, { at, answered }] of Object.entries(moments)) {
    test(`JOB-01 killed ${when}: the job is interrupted, the old key returns it and starts nothing, a new key does what is missing`, LONG, async () => {
      const { root, claims } = newReview({ claims: 4, submitted: true, policy: { probes: { min: 0, fraction: "0" } } });
      const seams = testSeams(`first ${when}`);
      const first = await serveReview(root, { seams });
      const [key, seen] = [randomUUID(), cursorOf(first.records.history.head)];
      let [copy, count] = [undefined as string | undefined, 0];
      const take = () => { copy ??= copyOf(root); };
      if ("step" in at) seams.steps.at(at.step, take);
      else first.records.writer.onDurable(({ events }) => { count += events.filter(({ type, actor }) => type === at.event && (type !== "check.recorded" || actor.kind === "model")).length; if (count >= at.count) take(); });
      const { job } = (await first.client.call("startAudit", { ...DOCUMENT, key, seen })).ok();
      await ended(first, job.job);

      const second = await serveReview(copy!);
      const interrupted = (await second.client.call("getJob", { params: { job: job.job } })).ok();
      assert.deepEqual([interrupted.kind, interrupted.state, interrupted.document, interrupted.result], ["audit", "interrupted", "review", undefined]);
      assert.deepEqual((await second.client.call("listJobs")).ok().items, [interrupted]);
      const old = await second.client.call("startAudit", { ...DOCUMENT, key, seen });
      assert.deepEqual([old.status, old.headers.get("idempotency-replayed"), old.ok().job], [202, "true", interrupted]);
      await settled();
      assert.deepEqual([second.models.asked("judge").length, eventsOf(second, "audit.started").length], [0, 1]);

      const done = claims.length - billedStatements(second).length;
      const again = (await second.client.call("startAudit", DOCUMENT)).ok();
      assert.equal(again.changed, true);
      assert.notEqual(again.job.job, job.job);
      assert.equal((await ended(second, again.job.job)).state, "succeeded");
      assert.equal(done, answered);
      assert.equal(billed(second).length, claims.length - answered);
      assert.deepEqual((await second.client.call("listJobs")).ok().items.map(({ state }) => state), ["succeeded", "interrupted"]);
    });
  }

  test("JOB-01 a build that was killed when it began has left nothing, and its key starts it, because that costs nothing", LONG, async () => {
    const { root } = newReview({ claims: 2 });
    const killed = await startProcess(root, { step: "job.started" });
    const build = { params: { document: "review" }, body: {}, key: randomUUID() };
    await assert.rejects(killed.client.call("startBuild", build));
    assert.equal((await killed.exited).signal, "SIGKILL");
    const next = await startProcess(root);
    assert.deepEqual((await next.client.call("listJobs")).ok().items, []);
    const again = await next.client.call("startBuild", build);
    assert.deepEqual([again.ok().changed, again.headers.get("idempotency-replayed")], [true, null]);
    assert.equal((await ended(next, again.ok().job.job)).state, "succeeded");
  });

  test("JOB-01 the end of a signature begins again with the server, once that is ready, and nobody can cancel it", async () => {
    const files = scripted("release_finish", { document: "review" });
    let state = "";
    const server = await serve({ release: ({ jobs, life }) => ({
      recovery: [{ name: "releases", order: 80, closing() {}, async before() {
        const job = jobs.start({ ...files.request, run(context) { state = life.status.state; return files.request.run(context); } });
        await settled();
        assert.deepEqual([jobs.view(job)!.state, files.contexts.length], ["queued", 0]);
      } }],
    }) });
    const { job } = await files.begun;
    assert.equal(state, "ready");
    const { details } = (await server.client.call("cancelJob", { params: { job }, body: {} })).refused("job_conflict");
    assert.deepEqual([details, files.contexts[0]!.signal.aborted], [{ job }, false]);
    files.succeed();
    await settled();
    assert.equal((await server.client.call("cancelJob", { params: { job }, body: {} })).ok().changed, false);
  });
});

/** Claims that still have no verdict of the auditor. */
function billedStatements(server: ReviewServer): Seen["statement"][] {
  const judged = new Set(eventsOf(server, "check.recorded").flatMap(({ data }) => (data.code === "M-SUPPORT-AUDIT" && "claim" in data.target ? [data.target.claim] : [])));
  return eventsOf(server, "audit.started")[0]!.data.claims.map(({ claim }) => claim).filter((claim) => !judged.has(claim));
}
