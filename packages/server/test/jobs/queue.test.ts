// SPDX-License-Identifier: AGPL-3.0-only

// The queue by itself: places, conflicts, how a job ends, and what gives way.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { OPERATIONS, type OperationId } from "../../src/contract/index.ts";
import { refuse } from "../../src/codes.ts";
import { EXCLUSIVE } from "../../src/jobs/queue.ts";
import { SAMPLE_MS } from "../../src/life/load.ts";
import type { JobContext, JobKind } from "../../src/ports/index.ts";
import { type Bench, bench, scripted, settled } from "./support.ts";

const ID = "01MAH21YM0CXA6HMNSRCPSAD66";
const OTHER = "01MAH21YM0CXA6HMNSRCPSAD67";
/** The command that starts each kind. Nobody asks for the end of a signature by itself. */
const COMMAND: Record<Exclude<JobKind, "release_finish">, OperationId> = {
  audit: "startAudit", build: "startBuild", release_gate: "startRelease", export: "exportBundle", verify_bundle: "verifyBundle", check_bibliography: "checkBibliography", library_import: "importLibrary",
};
const stateOf = ({ queue }: Bench, job: string) => queue.view(job)?.state;

describe("places", () => {
  test("two jobs run, thirty-two wait in their order, the next is refused, and a place that is given back can be taken", async () => {
    const it = bench();
    const jobs = Array.from({ length: 34 }, (_, n) => scripted("verify_bundle", { equal: `${n}` }));
    const ids = jobs.map(({ request }) => {
      assert.equal(it.queue.admit(request.kind, request.equal), undefined);
      return it.queue.start(request);
    });
    await settled();
    assert.deepEqual(ids.map((id) => stateOf(it, id)), [...Array<string>(2).fill("running"), ...Array<string>(32).fill("queued")]);
    assert.throws(() => it.queue.admit("verify_bundle", "one more"), { code: "too_many_jobs", details: { limit: 32 } });
    // Whoever asks for work that is on its way needs no place.
    assert.equal(it.queue.admit("verify_bundle", "33"), ids[33]);
    assert.equal(it.queue.cancel(ids[10]!), "asked");
    assert.equal(it.queue.admit("verify_bundle", "one more"), undefined);
    jobs[1]!.succeed();
    await settled();
    assert.deepEqual([stateOf(it, ids[1]!), stateOf(it, ids[2]!), stateOf(it, ids[3]!)], ["succeeded", "running", "queued"]);
  });

  test("the last 200 to end are remembered, however long they ran, and running ones are never forgotten", async () => {
    const it = bench({ finishedJobs: 3, published: { jobsRunning: 3 } });
    const [slow, endless] = [scripted("build"), scripted("export")];
    const [slowId, endlessId] = [it.queue.start(slow.request), it.queue.start(endless.request)];
    const quick: string[] = [];
    for (let n = 0; n < 5; n++) {
      const job = scripted("verify_bundle", { equal: `${n}` });
      quick.push(it.queue.start(job.request));
      job.succeed({ n });
      await settled();
    }
    slow.succeed();
    await settled();
    assert.deepEqual(it.queue.views.map(({ job }) => job), [endlessId, quick[3], quick[4], slowId]);
  });

  test("a job of the same kind and document with other parameters is in the way exactly where the contract has an answer for that", () => {
    const kinds = Object.entries(COMMAND) as [JobKind, OperationId][];
    assert.deepEqual([...EXCLUSIVE].toSorted(), kinds.filter(([, id]) => "job_conflict" in OPERATIONS.get(id)!.errors).map(([kind]) => kind).toSorted());
    for (const [kind] of kinds) {
      const it = bench();
      const job = it.queue.start(scripted(kind, { equal: "a", document: "review" }).request);
      assert.equal(it.queue.admit(kind, "a", "review"), job);
      assert.equal(it.queue.admit(kind, "b", "another"), undefined);
      if (EXCLUSIVE.has(kind)) assert.throws(() => it.queue.admit(kind, "b", "review"), { code: "job_conflict", details: { job } });
      else assert.equal(it.queue.admit(kind, "b", "review"), undefined);
    }
  });
});

describe("the end of a job", () => {
  test("a refusal keeps its code and names its files, any other error is internal and leaves its class in the log", async () => {
    const it = bench();
    const [modified, broken] = [scripted("build"), scripted("export")];
    const [first, second] = [it.queue.start(modified.request), it.queue.start(broken.request)];
    modified.fail(refuse("output_modified", { files: ["out/review/a\u202e.tex", "out/review/refs.bib"] }));
    broken.fail(new TypeError("cannot open /Users/someone/secret"));
    await settled();
    const [one, two] = [it.queue.view(first)!, it.queue.view(second)!];
    assert.deepEqual([one.state, one.error!.code], ["failed", "output_modified"]);
    assert.match(one.error!.message, /out\/review\/a\ufffd\.tex, out\/review\/refs\.bib$/);
    assert.deepEqual([two.state, two.error!.code], ["failed", "internal"]);
    assert.doesNotMatch(JSON.stringify(two), /secret/);
    assert.deepEqual(it.seams.log.entries.map(({ level, code, facts }) => [level, code, facts["job"], facts["kind"], facts["error"]]), [["error", "job_failed", second, "export", "TypeError"]]);
  });

  test("whatever is still on its way after the end of a job changes nothing any more", async () => {
    const it = bench();
    const job = scripted("audit");
    const id = it.queue.start(job.request);
    const context = await job.begun;
    context.progress("checking claims", 1, 3);
    context.waiting({ on: "provider", name: "a\u202eb", attempt: 2 });
    context.progress("checking claims", 2, 3);
    assert.deepEqual(it.queue.view(id)!.progress, { phase: "checking claims", done: 2, total: 3, waiting: { on: "provider", name: "a\ufffdb", attempt: 2 } });
    job.succeed();
    await settled();
    const [last, count] = [it.queue.view(id)!, it.frames.length];
    assert.deepEqual([last.state, last.progress], ["succeeded", { phase: "checking claims", done: 2, total: 3 }]);
    context.progress("checking claims", 3, 3);
    context.waiting({ on: "slot" });
    assert.equal(it.queue.cancel(id), "finished");
    assert.deepEqual([it.queue.view(id), it.frames.length], [last, count]);
    assert.deepEqual(it.frames.map(({ revision }) => revision), it.frames.map((_, n) => n + 1));
  });

  test("a job that has done its work when it is cancelled has succeeded", async () => {
    const it = bench();
    const job = scripted("build", { deaf: true });
    const id = it.queue.start(job.request);
    const { signal } = await job.begun;
    assert.equal(it.queue.cancel(id), "asked");
    await settled();
    assert.deepEqual([signal.aborted, stateOf(it, id)], [true, "running"]);
    job.succeed({ build: "done" });
    await settled();
    assert.deepEqual([stateOf(it, id), it.queue.view(id)!.cancelRequested, it.queue.result(id)], ["succeeded", true, { build: "done" }]);
  });

  test("cancelled before its turn: one without a recorded start never runs, and any other records its end at once, beside those that work", async () => {
    const it = bench();
    const busy = [scripted("export"), scripted("verify_bundle")];
    for (const { request } of busy) it.queue.start(request);
    const [plain, recorded] = [scripted("build"), scripted("audit", { id: ID })];
    const [first] = [it.queue.start(plain.request), it.queue.start(recorded.request)];
    assert.deepEqual([it.queue.cancel(first), it.queue.cancel(ID)], ["asked", "asked"]);
    await settled();
    assert.deepEqual([stateOf(it, first), stateOf(it, ID)], ["cancelled", "cancelled"]);
    assert.equal(plain.contexts.length, 0);
    assert.deepEqual(recorded.contexts.map(({ signal }) => signal.aborted), [true]);
    // Neither has taken a place, nor given one away that it did not have.
    const next = scripted("check_bibliography");
    it.queue.start(next.request);
    await settled();
    assert.equal(next.contexts.length, 0);
    busy[0]!.succeed();
    await next.begun;
  });
});

describe("parts", () => {
  /** A gate that has begun and waits for what the test makes its part. */
  async function gate(it: Bench, id = OTHER): Promise<{ parent: JobContext; end: ReturnType<typeof scripted> }> {
    const end = scripted("release_gate", { id, document: "review" });
    it.queue.start(end.request);
    return { parent: await end.begun, end };
  }

  test("a part has the slot of its job, gives back what it makes, and can be looked at by its own ID", async () => {
    const it = bench({ published: { jobsRunning: 1 } });
    const { parent, end } = await gate(it);
    const part = scripted("audit", { id: ID, document: "review" });
    const working = it.queue.inside(parent, part.request);
    await part.begun;
    assert.deepEqual([stateOf(it, ID), it.queue.view(OTHER)!.progress], ["running", { phase: "release gate", done: 0, waiting: { on: "job", job: ID } }]);
    part.succeed({ audit: 1 });
    assert.deepEqual(await working, { audit: 1 });
    assert.deepEqual([stateOf(it, ID), stateOf(it, OTHER), it.queue.view(OTHER)!.progress!.waiting], ["succeeded", "running", undefined]);
    end.succeed();
  });

  test("a job that is cancelled takes its part along and ends after it, also if it begins the part only then", async () => {
    const it = bench();
    const { parent, end } = await gate(it);
    const part = scripted("audit", { id: ID, document: "review", deaf: true });
    const working = it.queue.inside(parent, part.request);
    const { signal } = await part.begun;
    it.queue.cancel(OTHER);
    await settled();
    assert.deepEqual([signal.aborted, it.queue.view(ID)!.cancelRequested, stateOf(it, ID)], [true, true, "running"]);
    // It still records its end, and until then it is not over for the job either.
    const race = await Promise.race([working.catch(() => "over"), settled().then(() => "waits")]);
    assert.equal(race, "waits");
    part.fail(new Error("recorded"));
    await assert.rejects(working, /recorded/);
    const late = scripted("audit", { id: "01MAH21YM0CXA6HMNSRCPSAD68", equal: "late" });
    await assert.rejects(it.queue.inside(parent, late.request));
    assert.deepEqual([late.contexts.length, late.contexts[0]!.signal.aborted, stateOf(it, "01MAH21YM0CXA6HMNSRCPSAD68")], [1, true, "cancelled"]);
    end.fail(new Error("cancelled"));
  });

  test("an equal job that has ended a moment ago counts, and nothing is done again", async () => {
    const it = bench();
    const audit = scripted("audit", { id: ID });
    it.queue.start(audit.request);
    const { parent, end } = await gate(it);
    audit.succeed({ audit: "that one" });
    await settled();
    const again = scripted("audit", { id: ID });
    assert.deepEqual([await it.queue.inside(parent, again.request), again.contexts.length], [{ audit: "that one" }, 0]);
    end.succeed();
  });
});

describe("load and the state of the server", () => {
  test("LIFE-11 under load builds, exports, imports and checks of files wait until it is over, audits, gates and signatures do not", async () => {
    const it = bench({ published: { jobsRunning: 20 } });
    const { clock } = it.seams;
    for (let count = 0; count < 10; count++) { clock.stall(SAMPLE_MS + 400); clock.advance(0); }
    assert.equal(it.life.yields("jobs"), true);
    const kinds = [...Object.keys(COMMAND), "release_finish"] as JobKind[];
    const ids = new Map(kinds.map((kind) => [kind, it.queue.start(scripted(kind).request)]));
    await settled();
    const running = () => kinds.filter((kind) => stateOf(it, ids.get(kind)!) === "running");
    assert.deepEqual(running().toSorted(), ["audit", "release_finish", "release_gate"]);
    for (let count = 0; count < 25; count++) clock.advance(SAMPLE_MS);
    assert.equal(it.life.yields("jobs"), false);
    assert.deepEqual(running(), kinds);
  });

  test("nothing begins before the server is ready", async () => {
    const it = bench({}, false);
    const job = scripted("release_finish");
    const id = it.queue.start(job.request);
    await settled();
    assert.deepEqual([stateOf(it, id), job.contexts.length], ["queued", 0]);
    it.life.ready();
    await job.begun;
  });

  test("a stop waits until every job has ended", async () => {
    const it = bench();
    const job = scripted("audit", { id: ID, deaf: true });
    it.queue.start(job.request);
    const { signal } = await job.begun;
    let over = false;
    const stopped = it.life.stop("stopping").then(() => { over = true; });
    await settled();
    assert.deepEqual([signal.aborted, over], [true, false]);
    job.fail(new Error("recorded"));
    await stopped;
    assert.equal(stateOf(it, ID), "interrupted");
  });

  for (const [why, code] of [["stopping", "stopping"], ["write_failed", "read_only"]] as const) {
    test(`${why}: every job is ended, those with a recorded start as interrupted, and nothing begins any more`, async () => {
      const it = bench();
      const [audit, build, queued, waiting] = [scripted("audit", { id: ID }), scripted("build"), scripted("release_gate", { id: OTHER }), scripted("export")];
      const ids = [audit, build, queued, waiting].map(({ request }) => it.queue.start(request));
      await build.begun;
      await (why === "stopping" ? it.life.stop(why) : it.life.degrade(why));
      assert.deepEqual(ids.map((id) => [stateOf(it, id), it.queue.view(id)!.error?.code, it.queue.view(id)!.cancelRequested]), [
        ["interrupted", undefined, false], ["failed", code, false], ["interrupted", undefined, false], ["failed", code, false],
      ]);
      // What was accepted a moment before may record how it ended.
      assert.deepEqual([queued.contexts.map(({ signal }) => signal.aborted), waiting.contexts.length], [[true], 0]);
      assert.throws(() => it.queue.admit("build", "b"), { code });
      const late = scripted("release_finish", { id: "01MAH21YM0CXA6HMNSRCPSAD68" });
      assert.equal(stateOf(it, it.queue.start(late.request)), "interrupted");
      await settled();
      assert.equal(late.contexts.length, 0);
      assert.deepEqual(it.seams.log.entries.filter(({ level }) => level === "error"), []);
    });
  }
});
