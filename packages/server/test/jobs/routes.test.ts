// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { KERNEL_ACTOR, foldEvents } from "@keraia/kernel/core";
import type { LedgerEvent, NewEvent } from "@keraia/schema";
import { lastRecorded, recordedJob, recordedResult } from "../../src/jobs/recorded.ts";
import type { State } from "../../src/ports/index.ts";
import { copyOf, newReview } from "../audit/support.ts";
import { ended, eventsOf, heldAuditor, scripted, serve, serveReview, settled } from "./support.ts";

const ULID = "01MAH21YM0CXA6HMNSRCPSAD66";
const NOTHING = { body: {} };

describe("the routes of jobs", () => {
  test("the list has the newest first, frames and lists have no result, and only `getJob` of a job that has succeeded shows it", async () => {
    const server = await serve();
    const { core: { jobs }, client, seams } = server;
    const stream = await client.stream();
    await stream.until("status");
    const [first, second] = [scripted("release_gate"), scripted("build", { document: "review" })];
    const one = jobs.start(first.request);
    seams.clock.advance(1_000);
    const two = jobs.start(second.request);
    first.succeed({ release: ULID });
    second.fail(new Error("no"));
    const frame = await stream.until("job", ({ data }) => data.job === one && data.endedAt !== undefined);
    assert.equal("result" in frame.data, false);
    const { items } = (await client.call("listJobs")).ok();
    assert.deepEqual(items.map(({ job, state, document }) => [job, state, document]), [[two, "failed", "review"], [one, "succeeded", undefined]]);
    assert.ok(items.every((job) => !("result" in job)));
    assert.deepEqual((await client.call("getJob", { params: { job: one } })).ok(), { ...items[1], result: { release: ULID } });
    assert.deepEqual((await client.call("getJob", { params: { job: two } })).ok(), items[0]);
    assert.deepEqual([jobs.view(one), jobs.active!()], [items[1], []]);
  });

  test("a result that is not in the contract is not sent", async () => {
    const { core: { jobs }, client, seams } = await serve();
    const job = scripted("release_gate");
    const id = jobs.start(job.request);
    job.succeed({ release: "R1" });
    await settled();
    (await client.call("getJob", { params: { job: id } })).refused("internal");
    assert.ok(seams.log.entries.some(({ level }) => level === "error"));
  });

  test("a job is cancelled once, one that has ended or does not exist changes nothing, and the same key gets the same answer", async () => {
    const { core: { jobs }, client, records } = await serve();
    const job = scripted("export", { deaf: true });
    const id = jobs.start(job.request);
    await job.begun;
    const [key, before] = [randomUUID(), records.history.head.seq];
    const cancel = (options: { key?: string } = {}) => client.call("cancelJob", { params: { job: id }, ...NOTHING, ...options });
    const asked = (await cancel({ key })).ok();
    assert.deepEqual([asked.changed, asked.recorded, asked.job.state, asked.job.cancelRequested], [true, undefined, "running", true]);
    assert.equal((await cancel()).ok().changed, false);
    job.fail(new Error("cancelled"));
    await settled();
    const over = (await cancel()).ok();
    assert.deepEqual([over.changed, over.job.state], [false, "cancelled"]);
    const again = await cancel({ key });
    assert.deepEqual([again.headers.get("idempotency-replayed"), again.ok().job.job], ["true", id]);
    assert.equal(records.history.head.seq, before);
    (await client.call("cancelJob", { params: { job: ULID }, ...NOTHING })).refused("not_found");
    (await client.call("getJob", { params: { job: ULID } })).refused("not_found");
  });

  test("a job that is started inside of a command begins after it, so it can record something at once", async () => {
    const { core: { jobs, journal }, records } = await serve();
    const written = Promise.withResolvers<unknown>();
    const note = (term: string): NewEvent => ({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: [term], removed: [] } });
    await journal.record((tx) => {
      jobs.start({ kind: "build", equal: "", run: () => { const work = journal.record((own) => { own.append(note("second")); }); work.then(written.resolve, written.reject); return work; } });
      tx.append(note("first"));
    });
    await written.promise;
    assert.deepEqual(records.history.after(-1, Infinity).slice(-2).map(({ data }) => (data as { added?: string[] }).added), [["first"], ["second"]]);
  });

  test("whoever hears the signal of a cancelled job can record something at once", async () => {
    const { core: { jobs, journal }, client, records } = await serve();
    const written = Promise.withResolvers<unknown>();
    const job = jobs.start({
      kind: "build", equal: "", run: ({ signal }) => new Promise((_, reject) => {
        signal.addEventListener("abort", () => {
          journal.record((tx) => { tx.append({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: ["A1"], removed: [] } }); }).then(written.resolve, written.reject);
          reject(signal.reason as Error);
        });
      }),
    });
    await settled();
    (await client.call("cancelJob", { params: { job }, ...NOTHING })).ok();
    await written.promise;
    assert.equal(records.history.after(-1, Infinity).at(-1)!.type, "glossary.updated");
  });

  test("LIFE-06 a job can be cancelled in read_only, and the answer says that nothing was written down", async () => {
    const { core: { jobs }, client, life, seams } = await serve();
    const job = scripted("export", { deaf: true });
    const id = jobs.start(job.request);
    const { signal } = await job.begun;
    const ending = seams.steps.hold("stop.jobs");
    const degraded = life.degrade("write_failed");
    await ending.reached;
    assert.equal(signal.aborted, false);
    const { changed, recorded } = (await client.call("cancelJob", { params: { job: id }, ...NOTHING })).ok();
    assert.deepEqual([changed, recorded, signal.aborted], [true, false, true]);
    job.fail(new Error("cancelled"));
    ending.release();
    await degraded;
    assert.equal((await client.call("getJob", { params: { job: id } })).ok().state, "cancelled");
    assert.equal((await client.call("cancelJob", { params: { job: id }, ...NOTHING })).ok().changed, false);
  });

  test("an audit is found after a restart with its result, and one that a stop has cut off has an end in the ledger", async () => {
    const { root } = newReview({ claims: 2, submitted: true });
    const first = await serveReview(root);
    const { job } = (await first.client.call("startAudit", { params: { document: "review" }, ...NOTHING })).ok();
    const whole = await ended(first, job.job);
    await first.stop();
    const second = await serveReview(root);
    const found = (await second.client.call("getJob", { params: { job: job.job } })).ok();
    assert.deepEqual([found.state, found.result], ["succeeded", whole.result]);
    assert.equal((await second.client.call("cancelJob", { params: { job: job.job }, ...NOTHING })).ok().changed, false);
  });

  test("HTTP-15 a full queue refuses the next job before anything is recorded, disturbs none that runs, and the same key works later", async () => {
    const { root } = newReview({ claims: 2, submitted: true });
    const server = await serveReview(root);
    const { core: { jobs, limits }, client, records, seams } = server;
    const begins = seams.steps.hold("job.started");
    const { job } = (await client.call("startAudit", { params: { document: "review" }, ...NOTHING })).ok();
    await begins.reached;
    const others = Array.from({ length: limits.published.jobsQueued + 1 }, (_, n) => scripted("export", { equal: `${n}` }));
    const ids = others.map(({ request }) => jobs.start(request));
    const [head, gate] = [records.history.head.seq, { body: { document: "review" }, key: randomUUID() }];
    const answer = await client.call("startRelease", gate);
    assert.deepEqual([answer.refused("too_many_jobs").details, answer.headers.get("retry-after"), records.history.head.seq], [{ limit: 32 }, "1", head]);
    begins.release();
    assert.equal((await ended(server, job.job)).state, "succeeded");
    assert.equal(jobs.cancel(ids.at(-1)!), "asked");
    assert.equal((await client.call("startRelease", gate)).ok().changed, true);
  });

  test("LIFE-01 a stop ends a running audit and one that still waits, and the ledger has the end of both before the lock is free", async () => {
    const { root } = newReview({ claims: 2, submitted: true });
    const auditor = heldAuditor();
    const running = await serveReview(root, auditor);
    (await running.client.call("startAudit", { params: { document: "review" }, ...NOTHING })).ok();
    await auditor.reached;
    const stopping = running.stop();
    await settled();
    auditor.release();
    await stopping;
    assert.deepEqual(eventsOf(running, "audit.completed").map(({ data }) => data.outcome), ["aborted"]);

    const waiting = await serveReview(copyOf(root));
    for (const kind of ["export", "build"] as const) waiting.core.jobs.start(scripted(kind).request);
    const { job } = (await waiting.client.call("startAudit", { params: { document: "review" }, ...NOTHING })).ok();
    assert.equal(job.state, "queued");
    await waiting.stop();
    assert.deepEqual(eventsOf(waiting, "audit.completed").map(({ data }) => data.outcome), ["aborted", "aborted"]);
    assert.equal(waiting.models.asked("judge").length, 0);
    assert.deepEqual([waiting, running].flatMap(({ seams }) => seams.log.entries.filter(({ level }) => level === "error")), []);
  });
});

describe("jobs of the ledger", () => {
  const event = (id: string, type: string, data: object, ts = "2026-12-23T09:00:00.000Z") => ({ id, type, ts, data }) as unknown as LedgerEvent;
  const stateOf = (events: LedgerEvent[]): State => ({ head: { seq: 0, hash: "sha256:0" as never }, of: (projection) => foldEvents(events, projection) });

  test("a gate that has judged has succeeded, whatever its outcome, and a run before it without an end was interrupted", () => {
    const state = stateOf([
      event("A", "release.started", { release: "R", document: "review" }),
      event("B", "release.started", { release: "R", document: "review" }),
      event("C", "release.gated", { release: "R", document: "review", outcome: "blocked" }, "2026-12-23T09:05:00.000Z"),
    ]);
    const [first, second] = [recordedJob(state, "A")!, recordedJob(state, "B")!];
    assert.deepEqual([first.kind, first.state, first.endedAt, recordedResult(state, "A")], ["release_gate", "interrupted", undefined, undefined]);
    assert.deepEqual([second.state, second.endedAt, recordedResult(state, "B")], ["succeeded", "2026-12-23T09:05:00.000Z", { release: "R" }]);
    assert.deepEqual(lastRecorded(state, 1), [second]);
    assert.equal(recordedJob(state, "C"), undefined);
  });
});
