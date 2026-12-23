// SPDX-License-Identifier: AGPL-3.0-only

// The jobs of this process: who waits, who runs, and how each of them ended. What a job achieves is in the ledger, so
// nothing here has to survive the process.

import { newUlid } from "@keraia/kernel/core";
import type { Ulid } from "@keraia/schema";
import { errorEntry, isErrorCode, refuse } from "../codes.ts";
import type { Job } from "../contract/index.ts";
import { factsOf } from "../fault.ts";
import type { Limits } from "../limits.ts";
import { type Feed, type JobContext, type JobKind, type JobRequest, type Jobs, type Leaving, type Life, Refusal, type Waiting } from "../ports/index.ts";
import type { Seams } from "../seams.ts";
import { displayText } from "../text.ts";

export interface QueueDeps extends Pick<Seams, "clock" | "random" | "steps" | "log"> {
  readonly feed: Pick<Feed, "job">;
  readonly life: Pick<Life, "status" | "onChange" | "onLeaving" | "yields">;
  readonly limits: Pick<Limits, "published" | "finishedJobs">;
}

/** Kinds whose command knows `job_conflict`: of one document they do not run side by side with other parameters. AUDIT and RELEASE see to that themselves, by the ledger. */
export const EXCLUSIVE: ReadonlySet<JobKind> = new Set<JobKind>(["build", "export", "library_import"]);
/** Checks, gates and the end of a signature never give way to load (LIFE-11). */
const NEVER_YIELD: ReadonlySet<JobKind> = new Set<JobKind>(["audit", "release_gate", "release_finish"]);

type View = Omit<Job, "result">;
type Shown = NonNullable<View["progress"]>;

interface Entry {
  readonly request: JobRequest;
  readonly abort: AbortController;
  /** The job that this one is a part of. */
  readonly parent: Entry | undefined;
  /** Settles as `run` does. */
  readonly end: PromiseWithResolvers<unknown>;
  view: View;
  result?: unknown;
}

const isOver = ({ view }: Entry): boolean => view.endedAt !== undefined;

export class JobQueue implements Jobs {
  readonly #deps: QueueDeps;
  /** Those that have ended are in the order of their end. */
  readonly #jobs = new Map<Ulid, Entry>();
  readonly #waiting: Entry[] = [];
  /** Who has a slot. A part has none of its own, and neither has a job that only records its end. */
  readonly #slots = new Set<Entry>();
  #left: Leaving | undefined;

  constructor(deps: QueueDeps) {
    this.#deps = deps;
    deps.life.onLeaving("jobs", (why) => this.#leave(why));
    // The server is ready, or the load is over.
    deps.life.onChange(() => this.#next());
  }

  get views(): View[] { return [...this.#jobs.values()].map(({ view }) => view); }
  view(job: Ulid): View | undefined { return this.#jobs.get(job)?.view; }
  result(job: Ulid): unknown { return this.#jobs.get(job)?.result; }

  admit(kind: JobKind, equal: string, document?: string): Ulid | undefined {
    const { published: { jobsQueued: limit } } = this.#deps.limits;
    const same = this.#equal(kind, equal);
    if (same) return same.view.job;
    if (this.#left) throw this.#gone();
    const other = EXCLUSIVE.has(kind) ? this.#find(({ request }) => request.kind === kind && request.document === document) : undefined;
    if (other) throw refuse("job_conflict", { job: other.view.job });
    if (this.#waiting.length >= limit) throw refuse("too_many_jobs", { limit });
    return undefined;
  }

  start(request: JobRequest): Ulid {
    const entry = this.#enter(request);
    if (this.#left) this.#fail(entry, this.#gone());
    else this.#waiting.push(entry);
    this.#next();
    return entry.view.job;
  }

  async inside<T>(parent: JobContext, request: JobRequest<T>): Promise<T> {
    const host = this.#jobs.get(parent.job);
    if (!host) throw new Error("only a running job has parts");
    // By its ID as well: a job that the ledger called running a moment ago may have ended since.
    const same = (request.id && this.#jobs.get(request.id)) ?? this.#equal(request.kind, request.equal);
    if (same) return await this.#join(parent, same) as T;
    const part = this.#enter(request, host);
    parent.waiting({ on: "job", job: part.view.job });
    if (host.view.cancelRequested) this.#ask(part);
    else if (this.#left) this.#stop(part);
    this.#begin(part);
    try {
      return await part.end.promise as T;
    } finally {
      parent.waiting(null);
    }
  }

  async #join(parent: JobContext, other: Entry): Promise<unknown> {
    parent.waiting({ on: "job", job: other.view.job });
    const isTakenOver = this.#unqueue(other);
    if (isTakenOver) this.#begin(other);
    try {
      return await Promise.race([other.end.promise, aborted(parent.signal)]);
    } finally {
      // Somebody else has asked for it, so it goes on, and has the slot of the job that it was a part of.
      if (isTakenOver && !isOver(other)) this.#slots.add(other);
      parent.waiting(null);
    }
  }

  cancel(job: Ulid): "asked" | "finished" | "refused" | "unknown" {
    const entry = this.#jobs.get(job);
    if (!entry) return "unknown";
    if (isOver(entry)) return "finished";
    // The signature is given, and what it promises has to happen.
    if (entry.request.kind === "release_finish") return "refused";
    this.#ask(entry);
    return "asked";
  }

  #ask(entry: Entry): void {
    if (entry.view.cancelRequested) return;
    this.#show(entry, { cancelRequested: true });
    for (const part of this.#jobs.values()) if (part.parent === entry && !isOver(part)) this.#ask(part);
    this.#stop(entry);
  }

  #stop(entry: Entry): void {
    // Not now, because this may be inside a command, where nobody who hears the signal could record anything.
    queueMicrotask(() => entry.abort.abort());
    if (!this.#unqueue(entry)) return;
    // What has a recorded start gets a recorded end, at once and without a slot, because it does nothing else any more.
    if (entry.request.id !== undefined) this.#begin(entry);
    else this.#fail(entry, new Error("ended before its turn"));
  }

  async #leave(why: Leaving): Promise<void> {
    this.#left = why;
    const open = [...this.#jobs.values()].filter((entry) => !isOver(entry));
    for (const entry of open) this.#stop(entry);
    await Promise.allSettled(open.map(({ end }) => end.promise));
  }

  #next(): void {
    const { life, limits } = this.#deps;
    while (life.status.state === "ready" && this.#slots.size < limits.published.jobsRunning) {
      const next = this.#waiting.find(({ request }) => NEVER_YIELD.has(request.kind) || !life.yields("jobs"));
      if (!next) return;
      this.#unqueue(next);
      this.#slots.add(next);
      this.#begin(next);
    }
  }

  #begin(entry: Entry): void {
    void this.#run(entry).then(() => {
      this.#slots.delete(entry);
      this.#next();
    });
  }

  async #run(entry: Entry): Promise<void> {
    const { request, end } = entry;
    this.#show(entry, { state: "running", startedAt: this.#now() });
    try {
      await this.#deps.steps.reach("job.started");
      entry.result = await request.run(this.#contextOf(entry));
      this.#finish(entry, { state: "succeeded" });
      end.resolve(entry.result);
    } catch (error) {
      this.#fail(entry, error);
    }
  }

  #contextOf(entry: Entry): JobContext {
    const shown = (): Shown => entry.view.progress ?? { phase: entry.request.kind.replaceAll("_", " "), done: 0 };
    return {
      job: entry.view.job, signal: entry.abort.signal,
      progress: (phase, done, total) => {
        const { waiting } = shown();
        this.#show(entry, { progress: { phase, done, ...(total !== undefined && { total }), ...(waiting && { waiting }) } });
      },
      waiting: (on) => {
        const { waiting, ...progress } = shown();
        if (on || waiting) this.#show(entry, { progress: { ...progress, ...(on && { waiting: clean(on) }) } });
      },
    };
  }

  #enter(request: JobRequest, parent?: Entry): Entry {
    const { clock, random, feed } = this.#deps;
    const job = request.id ?? newUlid({ now: () => clock.now(), random });
    const entry: Entry = {
      request, parent, abort: new AbortController(), end: Promise.withResolvers(),
      view: { job, kind: request.kind, state: "queued", revision: 1, createdAt: this.#now(), cancelRequested: false, ...(request.document !== undefined && { document: request.document }) },
    };
    // Mostly nobody waits for it, and then its failure is only shown.
    entry.end.promise.catch(() => {});
    this.#jobs.set(job, entry);
    feed.job(entry.view);
    return entry;
  }

  /** Each change is a frame. After the end of a job there is none, whatever parts of its work are still on their way. */
  #show(entry: Entry, change: Partial<View>): void {
    if (isOver(entry)) return;
    entry.view = { ...entry.view, ...change, revision: entry.view.revision + 1 };
    this.#deps.feed.job(entry.view);
  }

  #fail(entry: Entry, error: unknown): void {
    this.#finish(entry, this.#fateOf(entry, error));
    entry.end.reject(error);
  }

  #fateOf({ request, view }: Entry, error: unknown): Pick<View, "state" | "error"> {
    if (view.cancelRequested) return { state: "cancelled" };
    // The ledger knows that it had begun, and after a restart it is called the same.
    if (this.#left && request.id !== undefined) return { state: "interrupted" };
    const cause = this.#left ? this.#gone() : error;
    if (cause instanceof Refusal && isErrorCode(cause.code)) return { state: "failed", error: { code: cause.code, message: messageOf(cause.code, cause.details) } };
    this.#deps.log.write("error", "job_failed", { job: view.job, kind: request.kind, ...factsOf(error) });
    return { state: "failed", error: { code: "internal", message: "The job failed. The log of the server has the entry." } };
  }

  #finish(entry: Entry, change: Pick<View, "state" | "error">): void {
    const { job, progress } = entry.view;
    this.#show(entry, { ...change, endedAt: this.#now(), ...(progress && { progress: withoutWaiting(progress) }) });
    this.#jobs.delete(job);
    const over = [...this.#jobs.values()].filter(isOver);
    // Whoever has waited an hour for this one still finds it, although many others have ended meanwhile.
    for (const { view } of over.slice(0, Math.max(0, over.length + 1 - this.#deps.limits.finishedJobs))) this.#jobs.delete(view.job);
    this.#jobs.set(job, entry);
  }

  #gone(): Refusal { return refuse(this.#left === "stopping" || this.#left === "restarting" ? "stopping" : "read_only"); }
  #now(): string { return new Date(this.#deps.clock.now()).toISOString(); }
  #equal(kind: JobKind, equal: string): Entry | undefined { return this.#find(({ request }) => request.kind === kind && request.equal === equal); }
  #find(fits: (entry: Entry) => boolean): Entry | undefined { return [...this.#jobs.values()].find((entry) => !isOver(entry) && fits(entry)); }

  #unqueue(entry: Entry): boolean {
    const at = this.#waiting.indexOf(entry);
    if (at !== -1) this.#waiting.splice(at, 1);
    return at !== -1;
  }
}

const withoutWaiting = ({ waiting: _, ...progress }: Shown): Shown => progress;

/** Names of models and registries come from the settings of the project. */
const clean = ({ name, ...waiting }: Waiting): Waiting => ({ ...waiting, ...(name !== undefined && { name: displayText(name) }) });

function messageOf(code: Parameters<typeof errorEntry>[0], details: Refusal["details"]): string {
  const { message } = errorEntry(code);
  const files = details?.["files"];
  return Array.isArray(files) ? `${message} ${files.map((file) => displayText(String(file))).join(", ")}` : message;
}

const aborted = (signal: AbortSignal): Promise<never> => new Promise((_, reject) => {
  const give = () => { reject(signal.reason as Error); };
  if (signal.aborted) give();
  else signal.addEventListener("abort", give, { once: true });
});
