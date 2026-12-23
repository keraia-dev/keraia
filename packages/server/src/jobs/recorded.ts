// SPDX-License-Identifier: AGPL-3.0-only

// Jobs whose start is in the ledger, because they cost money: audits and release gates. The ID of such a job is that of
// its first event, so it is found again after the process that ran it has ended or forgotten it.

import { auditSummary } from "@keraia/host";
import type { Projection } from "@keraia/kernel/core";
import type { LedgerEvent, Ulid } from "@keraia/schema";
import type { Job, JobResult } from "../contract/index.ts";
import type { State } from "../ports/index.ts";
import { namesShown } from "../text.ts";

interface Recorded {
  readonly started: LedgerEvent<"audit.started"> | LedgerEvent<"release.started">;
  ended?: LedgerEvent<"audit.completed"> | LedgerEvent<"release.gated">;
}

/** By the ID of the job, in the order of their start, and those without an end by the audit or the release. */
const recordedState: Projection<{ jobs: Map<Ulid, Recorded>; open: Map<Ulid, Recorded> }> = {
  init: () => ({ jobs: new Map(), open: new Map() }),
  on: {
    "audit.started": (state, event) => { begin(state, event.data.audit, event); },
    "audit.completed": (state, event) => { end(state, event.data.audit, event); },
    "release.started": (state, event) => { begin(state, event.data.release, event); },
    "release.gated": (state, event) => { end(state, event.data.release, event); },
  },
};
type RecordedState = ReturnType<typeof recordedState.init>;

function begin({ jobs, open }: RecordedState, subject: Ulid, started: Recorded["started"]): void {
  const job: Recorded = { started };
  jobs.set(started.id, job);
  // A release keeps its ID when its gate runs again. The run before that has no end then.
  open.set(subject, job);
}

function end({ open }: RecordedState, subject: Ulid, event: NonNullable<Recorded["ended"]>): void {
  const job = open.get(subject);
  if (job) job.ended = event;
  open.delete(subject);
}

const isDone = ({ ended }: Recorded): boolean => ended !== undefined && (ended.type === "release.gated" || ended.data.outcome === "completed");

/** Only for jobs that no longer run here. The ledger does not say why one of them did not come to its end. */
function viewOf(job: Recorded): Job {
  const { started: { id, type, ts, data: { document } }, ended } = job;
  return {
    job: id, kind: type === "audit.started" ? "audit" : "release_gate", state: isDone(job) ? "succeeded" : "interrupted", revision: 1, document,
    createdAt: ts, startedAt: ts, ...(ended && { endedAt: ended.ts }), cancelRequested: false,
  };
}

export function recordedJob(state: State, id: Ulid): Job | undefined {
  const job = state.of(recordedState).jobs.get(id);
  return job && viewOf(job);
}

/** The last ones that have begun. */
export const lastRecorded = (state: State, count: number): Job[] => [...state.of(recordedState).jobs.values()].slice(-count).map(viewOf);

export function recordedResult(state: State, id: Ulid): JobResult | undefined {
  const job = state.of(recordedState).jobs.get(id);
  if (!job || !isDone(job)) return undefined;
  const { started } = job;
  if (started.type === "release.started") return { release: started.data.release };
  const audit = auditSummary(state, started.data.audit);
  return audit && { audit };
}

/** Jobs that this process does not know, by their ID: audits and gates, and what other modules find. */
export class Recall {
  readonly #finders: ((state: State, job: Ulid) => Job | undefined)[] = [];

  add(find: (state: State, job: Ulid) => Job | undefined): void { this.#finders.push(find); }

  withResult(state: State, id: Ulid): Job | undefined {
    const recorded = recordedJob(state, id);
    if (recorded) return withResult(recorded, recordedResult(state, id));
    for (const find of this.#finders) {
      const job = find(state, id);
      if (job) return job;
    }
    return undefined;
  }

  /** Without its result, as in every answer but that of `getJob`. */
  job(state: State, id: Ulid): Job | undefined {
    const found = this.withResult(state, id);
    if (!found) return undefined;
    const { result: _, ...job } = found;
    return job;
  }
}

/** Whoever ran the job wrote the names of the auditor as it got them (READ-06). */
export const withResult = (job: Job, result: JobResult | undefined): Job =>
  ({ ...job, ...(result && { result: { ...result, ...(result.audit && { audit: { ...result.audit, auditor: namesShown(result.audit.auditor) } }) } }) });
