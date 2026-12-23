// SPDX-License-Identifier: AGPL-3.0-only

// What the tests of JOB share: jobs that a test ends, a queue without a server, and a server on which real audits run and
// a gate that does nothing but have its document audited. What else a gate does belongs to RELEASE.

import { KERNEL_ACTOR, newUlid } from "@keraia/kernel/core";
import type { EventType, LedgerEvent, Slug, Ulid } from "@keraia/schema";
import { Audits } from "../../../host/src/verify/audits.ts";
import type { Parts } from "../../src/app.ts";
import { createAudit } from "../../src/audit/index.ts";
import { type JobQueue, type QueueDeps, JobQueue as Queue } from "../../src/jobs/queue.ts";
import type { Job } from "../../src/contract/index.ts";
import { type ServerLife, createLife } from "../../src/life/index.ts";
import { LIMITS, type Limits } from "../../src/limits.ts";
import { createOutside } from "../../src/outside/index.ts";
import type { Core, CreateModule, JobContext, JobKind, JobRequest } from "../../src/ports/index.ts";
import { createStart } from "../../src/start/index.ts";
import { type Models, type Review, submission, verifiers } from "../audit/support.ts";
import { type TestSeams, testSeams } from "../support/seams.ts";
import { type TestServer, startTestServer } from "../support/server.ts";
import { within } from "../support/wait.ts";

/** A job that begins when it is its turn, and ends when the test says so. It ends by itself if it is cancelled, unless it is `deaf`. */
export interface Scripted {
  readonly request: JobRequest;
  /** What it was started with, once it has begun. */
  readonly begun: Promise<JobContext>;
  readonly contexts: readonly JobContext[];
  succeed(result?: unknown): void;
  fail(error: unknown): void;
}
export function scripted(kind: JobKind, { equal = "a", document, id, deaf = false }: { equal?: string; document?: Slug; id?: Ulid; deaf?: boolean } = {}): Scripted {
  const [begun, end, contexts] = [Promise.withResolvers<JobContext>(), Promise.withResolvers<unknown>(), [] as JobContext[]];
  end.promise.catch(() => {});
  return {
    contexts, succeed: end.resolve, fail: end.reject,
    get begun() { return within(begun.promise, () => `the ${kind} has not begun`); },
    request: {
      kind, equal, ...(document !== undefined && { document }), ...(id !== undefined && { id }),
      run(job) {
        contexts.push(job);
        begun.resolve(job);
        if (deaf) return end.promise;
        return Promise.race([end.promise, new Promise((_, reject) => {
          const give = () => { reject(job.signal.reason as Error); };
          if (job.signal.aborted) give();
          else job.signal.addEventListener("abort", give);
        })]);
      },
    },
  };
}

// ---- the queue alone

export interface Bench {
  readonly queue: JobQueue;
  readonly life: ServerLife;
  readonly seams: TestSeams;
  /** Every frame, in order. */
  readonly frames: Omit<Job, "result">[];
}
/** The queue with the real states of a server and no server. */
export function bench({ published, ...limits }: { published?: Partial<Limits["published"]>; finishedJobs?: number } = {}, ready = true): Bench {
  const seams = testSeams();
  const frames: Bench["frames"] = [];
  const life = createLife({ ...seams, limits: LIMITS });
  const deps: QueueDeps = { ...seams, life, feed: { job: (job) => { frames.push(job); } }, limits: { ...LIMITS, ...limits, published: { ...LIMITS.published, ...published } } };
  const queue = new Queue(deps);
  if (ready) life.ready();
  return { queue, life, seams, frames };
}

/** Until whatever can go on without the clock has gone on. */
export async function settled(): Promise<void> {
  for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => { setImmediate(resolve); });
}

// ---- the server

export type JobServer = TestServer & { readonly core: Core };
const none: CreateModule = () => ({});
const modules: Parts["modules"] = { read: none, http: none, sessions: none, sources: none, workspace: none, settings: none, review: none, audit: none, build: none, release: none, bundle: none };

/** Starts on a copy must not make the IDs of the server whose folder was copied. */
let starts = 0;
const nextSeams = (): TestSeams => testSeams(`jobs ${starts++}`);

/** A server without modules that would start jobs by themselves. */
export async function serve({ root, release = none, limits }: { root?: string; release?: CreateModule; limits?: Partial<Limits> } = {}): Promise<JobServer> {
  let core!: Core;
  const server = await startTestServer({ ...(root && { root }), seams: nextSeams(), ...(limits && { limits }), parts: { modules: { ...modules, release: (given) => release(core = given) } } });
  return { ...server, core };
}

const faux = (model: string, family: string) => ({ provider: "faux" as const, model, family });
/** In keraia.toml the models would need the consent of a person for this machine. */
const withModels: typeof createStart = (deps) => {
  const start = createStart(deps);
  return {
    ...start,
    inspect(folder) {
      const site = start.inspect(folder);
      return { ...site, config: { ...site.config, models: { check: faux("check-1", "faux/c"), judge: faux("judge-1", "faux/b") }, roles: { ...site.config.roles, checker: "check", auditor: "judge" } } };
    },
  };
};

export type ReviewServer = JobServer & { readonly models: Models };
/** A server on a project of `newReview`, with the real AUDIT and the gate below. */
export async function serveReview(root: string, { models = verifiers(), seams = nextSeams() }: { models?: Models; seams?: TestSeams } = {}): Promise<ReviewServer> {
  let core!: Core;
  const server = await startTestServer({
    root, seams,
    parts: { createStart: withModels, outside: (around) => ({ ...createOutside(around), models }), modules: { ...modules, audit: (given) => createAudit(core = given), release: gate } },
  });
  return { ...server, core, models };
}

export const eventsOf = <T extends EventType>({ records }: Pick<TestServer, "records">, type: T): LedgerEvent<T>[] => records.history.after(-1, Infinity).filter((event) => event.type === type) as unknown as LedgerEvent<T>[];

/** An auditor whose answers all wait until they are released. */
export function heldAuditor() {
  const [reached, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  return {
    models: verifiers({ gate: () => { reached.resolve(); return released.promise; } }), release: () => { released.resolve(); },
    get reached() { return within(reached.promise, () => "the auditor was asked nothing"); },
  };
}

/** The agent hands the document in, and AUDIT begins an audit by itself. */
export async function submit({ core }: JobServer, { session }: Pick<Review, "session">): Promise<void> {
  const ir = await core.blobs.store("{}", { class: "public" });
  await core.journal.record((tx) => { tx.append(submission(session, ir)); });
}

/** The job once it has ended, with its result. */
export async function ended({ client }: Pick<TestServer, "client">, id: Ulid): Promise<Job> {
  const stream = await client.stream();
  await stream.until("status");
  const job = (await client.call("getJob", { params: { job: id } })).ok();
  if (job.endedAt !== undefined) return job;
  await stream.until("job", ({ data }) => data.job === id && data.endedAt !== undefined);
  return (await client.call("getJob", { params: { job: id } })).ok();
}

/** The gate as far as JOB sees it: its acceptance is recorded with the key of the command, and its audit is a part of it. */
const gate: CreateModule = (core) => {
  const { jobs } = core;
  const audits = new Audits({ ...core, config: core.site.config });
  return {
    routes: {
      startRelease: {
        command: {
          decide(tx, { body: { document } }) {
            const running = jobs.admit("release_gate", document, document);
            if (running !== undefined) return { changed: false, body: { release: running, job: jobs.view(running)! } };
            return tx.append({ type: "release.started", actor: KERNEL_ACTOR, data: { release: newUlid(tx.kernel.runtime), document } });
          },
          committed([started], { body: { document } }) {
            jobs.start({
              kind: "release_gate", equal: document, document, id: started!.id,
              async run(job) {
                // Without the audit it would end as `blocked`, with `audit_missing`.
                await audits.settle(job, document).catch((error: unknown) => { if (job.signal.aborted) throw error; });
                return { release: started!.data["release" as never] };
              },
            });
          },
          answer: ([started], state) => ({ release: started!.data["release" as never], job: jobs.view(started!.id, state)! }),
        },
      },
    },
  };
};
