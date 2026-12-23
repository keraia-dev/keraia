// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { newUlid } from "@keraia/kernel/core";
import type { Ulid } from "@keraia/schema";
import type { JobContext, JobRequest } from "../../src/ports/index.ts";
import { isTrue, newReview } from "../audit/support.ts";
import { type Bench, bench, ended, eventsOf, heldAuditor, scripted, serveReview, settled, submit } from "./support.ts";

const LONG = { timeout: 300_000 };
const SECOND = 1_000;

type Name = "import" | "export" | "audit A" | "audit B" | "gate A" | "gate B";
/** Every order of the six, without those that only swap the documents or the two that need nothing. */
function orders(): Name[][] {
  const all = (names: readonly Name[]): Name[][] => (names.length === 0 ? [[]] : names.flatMap((name) => all(names.filter((other) => other !== name)).map((rest) => [name, ...rest])));
  const first = (order: Name[], one: Name, other: Name) => order.indexOf(one) < order.indexOf(other);
  return all(["import", "export", "audit A", "audit B", "gate A", "gate B"]).filter((order) => first(order, "import", "export") && first(order, "gate A", "gate B"));
}

/**
 * Two jobs that need nothing, an audit and a gate for each of two documents, on a virtual clock. As in AUDIT the ledger,
 * here a map, says whether an audit runs: whoever wants another one then joins it, and a gate waits for it.
 */
class Plan {
  readonly bench: Bench = bench({ published: { jobsRunning: 2 } });
  readonly ids = new Map<Name, Ulid>();
  /** The one that runs, for each document. */
  readonly #open = new Map<string, Ulid>();
  readonly #audited = new Set<string>();
  /** How each gate ended its wait. */
  readonly gates = new Map<string, "audited" | "audit_missing" | "cancelled">();
  /** How often each audit was carried out. */
  readonly runs = new Map<Ulid, number>();

  constructor(order: readonly Name[]) {
    for (const name of order) this.ids.set(name, this.#start(name));
  }

  #start(name: Name): Ulid {
    const { queue } = this.bench;
    const [kind, document] = name.split(" ") as [string, string];
    if (kind === "import" || kind === "export") return queue.start({ kind: kind === "import" ? "library_import" : "export", equal: "", run: ({ signal }) => this.#pass(3, signal) });
    if (kind === "gate") return queue.start({ kind: "release_gate", equal: document, document, id: this.#id(), run: (job) => this.#gate(document, job) });
    const running = this.#open.get(document);
    return running ?? queue.start(this.#audit(document));
  }

  /** AUDIT: recorded as begun before anybody runs it, and as ended by its run alone. */
  #audit(document: string): JobRequest {
    const id = this.#id();
    this.#open.set(document, id);
    return {
      kind: "audit", equal: `${document}:${id}`, document, id,
      run: async ({ signal }) => {
        this.runs.set(id, (this.runs.get(id) ?? 0) + 1);
        try {
          await this.#pass(2, signal);
          this.#audited.add(document);
        } finally {
          this.#open.delete(document);
        }
      },
    };
  }

  async #gate(document: string, job: JobContext): Promise<void> {
    await this.#pass(1, job.signal);
    const running = this.#open.get(document);
    try {
      if (running) await this.bench.queue.inside(job, { kind: "audit", equal: `${document}:${running}`, document, id: running, run: async () => {} });
      else if (!this.#audited.has(document)) await this.bench.queue.inside(job, this.#audit(document));
      await this.#pass(1, job.signal);
      this.gates.set(document, "audited");
    } catch (error) {
      this.gates.set(document, job.signal.aborted ? "cancelled" : "audit_missing");
      if (job.signal.aborted) throw error;
    }
  }

  #id(): Ulid { return newUlid({ now: () => this.bench.seams.clock.now(), random: this.bench.seams.random }); }

  #pass(seconds: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const stop = () => { cancel(); reject(signal.reason as Error); };
      const cancel = this.bench.seams.clock.after(seconds * SECOND, resolve);
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop);
    });
  }

  /** Lets time pass until every job is over, and looks at them after each second. */
  async finish(at?: { second: number; cancel: Name }): Promise<void> {
    for (let second = 0; second < 30; second++) {
      await this.#follow();
      if (second === at?.second) {
        this.bench.queue.cancel(this.ids.get(at.cancel)!);
        await this.#follow();
      }
      if (this.bench.queue.views.every(({ endedAt }) => endedAt !== undefined)) return;
      this.bench.seams.clock.advance(SECOND);
    }
    assert.fail(`some job never ended: ${JSON.stringify(this.bench.queue.views.map(({ kind, state, progress }) => ({ kind, state, progress })))}`);
  }

  /** Everything that needs no time. */
  async #follow(): Promise<void> {
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    this.#look();
  }

  #look(): void {
    const { views } = this.bench.queue;
    const running = views.filter(({ state }) => state === "running");
    for (const { kind, progress } of running) {
      const on = progress?.waiting?.job;
      if (on !== undefined) assert.notEqual(views.find(({ job }) => job === on)!.state, "queued", `a running ${kind} waits for a queued job`);
    }
    const atWork = running.filter(({ progress, cancelRequested }) => progress?.waiting?.on !== "job" && !cancelRequested);
    assert.ok(atWork.length <= 2, `${atWork.length} jobs work at the same time`);
  }
}

describe("JOB-03 two gates hold the slots their audits wait for", () => {
  test("JOB-03 in every order of two other jobs, two audits and two gates every job comes to its end, and every document is audited once", LONG, async () => {
    for (const order of orders()) {
      const plan = new Plan(order);
      await plan.finish();
      assert.ok(plan.bench.queue.views.every(({ state }) => state === "succeeded"), order.join(", "));
      assert.deepEqual([...plan.gates].toSorted(), [["A", "audited"], ["B", "audited"]], order.join(", "));
      assert.ok([...plan.runs.values()].every((count) => count === 1));
      assert.ok(plan.runs.size <= 2 + (["A", "B"].filter((document) => order.indexOf(`gate ${document}` as Name) < order.indexOf(`audit ${document}` as Name)).length));
    }
  });

  test("JOB-03 whichever job is cancelled at whichever moment, that one ends as cancelled, and all others come to their end", LONG, async () => {
    let gatesWithout = 0;
    for (const order of orders()) {
      for (const cancel of order) {
        for (let second = 0; second < 9; second++) {
          const plan = new Plan(order);
          const what = `${order.join(", ")}; ${cancel} cancelled after ${second} s`;
          await plan.finish({ second, cancel });
          const { views } = plan.bench.queue;
          const id = plan.ids.get(cancel)!;
          for (const { job, kind, state, cancelRequested } of views) {
            assert.equal(state, cancelRequested ? "cancelled" : "succeeded", what);
            // Nothing falls with it but the audit that a gate has begun itself.
            if (cancelRequested && job !== id) assert.ok(cancel.startsWith("gate") && kind === "audit" && ![...plan.ids.values()].includes(job), what);
          }
          for (const count of plan.runs.values()) assert.equal(count, 1, what);
          if ([...plan.gates.values()].includes("audit_missing")) gatesWithout++;
        }
      }
    }
    assert.ok(gatesWithout > 0, "no audit was cancelled while a gate waited for it");
  });

  /** Both slots are taken, one of them by the gate, which has not begun, and the audit of the submission is queued. */
  async function gateBeforeAudit(claims: number) {
    const review = newReview({ claims, policy: { probes: { min: 0, fraction: "0" } } });
    const auditor = heldAuditor();
    const server = await serveReview(review.root, auditor);
    const other = scripted("library_import");
    server.core.jobs.start(other.request);
    await other.begun;
    const begins = server.seams.steps.hold("job.started");
    // The gate itself does not ask whether something was handed in; that is for RELEASE.
    const gate = (await server.client.call("startRelease", { body: { document: "review" } })).ok().job.job;
    await begins.reached;
    await submit(server, review);
    await settled();
    const [audit] = eventsOf(server, "audit.started");
    const state = async (job: string) => (await server.client.call("getJob", { params: { job } })).ok();
    assert.deepEqual([(await state(gate)).state, (await state(audit!.id)).state], ["running", "queued"]);
    return { server, review, auditor, other, gate, audit: audit!.id, begins, state };
  }

  test("JOB-03 a gate takes over the audit of a submission that is queued behind it", async () => {
    const { server, review, auditor, other, gate, audit, begins, state } = await gateBeforeAudit(3);
    begins.release();
    await auditor.reached;
    assert.deepEqual([(await state(audit)).state, (await state(gate)).progress!.waiting], ["running", { on: "job", job: audit }]);
    auditor.release();
    assert.deepEqual([(await ended(server, audit)).state, (await ended(server, gate)).state], ["succeeded", "succeeded"]);
    assert.equal(eventsOf(server, "audit.started").length, 1);
    assert.equal(server.models.asked("judge").filter(isTrue).length, review.claims.length);
    other.succeed();
  });

  test("JOB-03 a person cancels the audit a gate waits for: the gate goes on without it", async () => {
    const { server, auditor, other, gate, audit, begins } = await gateBeforeAudit(3);
    begins.release();
    await auditor.reached;
    assert.equal((await server.client.call("cancelJob", { params: { job: audit }, body: {} })).ok().changed, true);
    auditor.release();
    assert.equal((await ended(server, audit)).state, "cancelled");
    assert.equal(eventsOf(server, "audit.completed")[0]!.data.outcome, "aborted");
    const { state, result, cancelRequested } = await ended(server, gate);
    assert.deepEqual([state, cancelRequested, result!.release !== undefined], ["succeeded", false, true]);
    other.succeed();
  });

  test("JOB-03 a cancelled gate does not take the audit of a submission with it", async () => {
    const { server, auditor, other, gate, audit, begins, state } = await gateBeforeAudit(3);
    begins.release();
    await auditor.reached;
    (await server.client.call("cancelJob", { params: { job: gate }, body: {} })).ok();
    assert.equal((await ended(server, gate)).state, "cancelled");
    assert.equal((await state(audit)).state, "running");
    // It works on, so it holds the slot of the gate.
    const third = scripted("export");
    server.core.jobs.start(third.request);
    await settled();
    assert.equal(third.contexts.length, 0);
    auditor.release();
    assert.equal((await ended(server, audit)).state, "succeeded");
    await third.begun;
    third.succeed();
    other.succeed();
  });
});
