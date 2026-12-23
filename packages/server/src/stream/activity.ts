// SPDX-License-Identifier: AGPL-3.0-only

// Frames about what goes on. They are made here field by field, like the views of events: other modules hand over
// whole objects, and only what the contract names may leave.

import type { Ulid } from "@keraia/schema";
import type { Job, StreamFrame } from "../contract/index.ts";
import type { Progress, SessionActivity, Waiting } from "../ports/index.ts";
import { brief } from "./texts.ts";

const waitingOf = ({ on, name, job, until, attempt }: Waiting): Waiting => ({
  on, ...(name !== undefined && { name: brief(name) }), ...(job && { job }), ...(until !== undefined && { until }), ...(attempt !== undefined && { attempt }),
});

export const progressFrame = ({ session, call, invocation, phase, done, total }: Progress): StreamFrame => ({
  event: "progress", data: { session, ...(call && { call }), ...(invocation && { invocation }), phase, ...(done !== undefined && { done }), ...(total !== undefined && { total }) },
});

export const sessionFrame = ({ session, state, pausedFor, turn, waiting, steps, unreadInputs, pendingChecks }: SessionActivity): StreamFrame => ({
  event: "session",
  data: { session, state, ...(pausedFor && { pausedFor }), ...(turn && { turn }), ...(waiting && { waiting: waitingOf(waiting) }), steps: { used: steps.used, limit: steps.limit }, unreadInputs, pendingChecks },
});

export const jobFrame = ({ job, revision, kind, state, document, createdAt, startedAt, endedAt, cancelRequested, progress, error }: Omit<Job, "result">): StreamFrame => ({
  event: "job",
  data: {
    job, revision, kind, state, ...(document !== undefined && { document }), createdAt, ...(startedAt !== undefined && { startedAt }), ...(endedAt !== undefined && { endedAt }), cancelRequested,
    ...(progress && { progress: { phase: brief(progress.phase), done: progress.done, ...(progress.total !== undefined && { total: progress.total }), ...(progress.waiting && { waiting: waitingOf(progress.waiting as Waiting) }) } }),
    ...(error && { error: { code: brief(error.code), message: brief(error.message, 4 * 1024) } }),
  },
});

/** The last word about each session and job, for clients that come later. What has ended is forgotten. */
export class Present {
  readonly #sessions = new Map<Ulid, StreamFrame>();
  readonly #jobs = new Map<Ulid, StreamFrame>();

  session(activity: SessionActivity): StreamFrame {
    const frame = sessionFrame(activity);
    if (activity.state === "ended") this.#sessions.delete(activity.session);
    else this.#sessions.set(activity.session, frame);
    return frame;
  }

  job(job: Omit<Job, "result">): StreamFrame {
    const frame = jobFrame(job);
    if (job.endedAt === undefined) this.#jobs.set(job.job, frame);
    else this.#jobs.delete(job.job);
    return frame;
  }

  /** What was said last about this session, in the words of its frame. */
  activity(session: Ulid): SessionActivity | undefined {
    const frame = this.#sessions.get(session);
    return frame?.event === "session" ? frame.data : undefined;
  }

  get frames(): readonly StreamFrame[] { return [...this.#sessions.values(), ...this.#jobs.values()]; }
}
