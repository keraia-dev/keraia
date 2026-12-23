// SPDX-License-Identifier: AGPL-3.0-only

// JOB. Work that outlives a request: two jobs run, the others wait, and each can be looked at and cancelled.

import type { History, Routes, ServerJobs } from "../ports/index.ts";
import { JobQueue, type QueueDeps } from "./queue.ts";
import { Recall } from "./recorded.ts";
import { cancelJob, getJob, listJobs } from "./routes.ts";

export interface JobDeps extends QueueDeps {
  readonly history: Pick<History, "read">;
}

export function createJobs({ history, ...deps }: JobDeps): ServerJobs & { readonly routes: Routes } {
  const queue = new JobQueue(deps);
  const recall = new Recall();
  return {
    admit: (kind, equal, document) => queue.admit(kind, equal, document),
    start: (request) => queue.start(request),
    inside: (parent, request) => queue.inside(parent, request),
    cancel: (job) => queue.cancel(job),
    view: (job, state) => queue.view(job) ?? (state && recall.job(state, job)),
    recall: (find) => { recall.add(find); },
    active: () => queue.views.filter(({ endedAt }) => endedAt === undefined),
    routes: { listJobs: listJobs(queue, history, deps.limits), getJob: getJob(queue, history, recall), cancelJob: { command: cancelJob(queue, recall) } },
  };
}
