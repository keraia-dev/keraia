// SPDX-License-Identifier: AGPL-3.0-only

import type { Ulid } from "@keraia/schema";
import { refuse } from "../codes.ts";
import { type Job, type JobResult, contract } from "../contract/index.ts";
import type { Limits } from "../limits.ts";
import type { CommandHandler, History, Plain } from "../ports/index.ts";
import type { JobQueue } from "./queue.ts";
import { type Recall, lastRecorded, withResult } from "./recorded.ts";

const isActive = ({ state }: Job): boolean => state === "queued" || state === "running";

/** The newest first. Every active job is there, and of the others as many as are remembered. */
export function listJobs(queue: JobQueue, history: Pick<History, "read">, { finishedJobs }: Pick<Limits, "finishedJobs">): Plain<"listJobs"> {
  return {
    answer() {
      const here = queue.views;
      const earlier = history.read((state) => lastRecorded(state, finishedJobs)).filter(({ job }) => !queue.view(job));
      const items = [...earlier, ...here].reverse().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return { items: items.filter((job, at) => isActive(job) || at < finishedJobs) };
    },
  };
}

export function getJob(queue: JobQueue, history: Pick<History, "read">, recall: Recall): Plain<"getJob"> {
  const find = (id: Ulid): Job | undefined => {
    const job = queue.view(id);
    if (!job) return history.read((state) => recall.withResult(state, id));
    return job.state === "succeeded" ? withResult(job, queue.result(id) as JobResult | undefined) : job;
  };
  return {
    answer({ params }) {
      const job = find(params.job);
      if (!job) throw refuse("not_found");
      const [problem] = contract.problems("Job", job);
      if (problem) throw new Error(`the result of the ${job.kind} job does not match the contract at ${problem.path}: ${problem.problem}`);
      return job;
    },
  };
}

/** Records nothing itself. The job records what it still has to, and in `read_only` it only ends. */
export function cancelJob(queue: JobQueue, recall: Recall): CommandHandler<"cancelJob"> {
  return {
    evenReadOnly: true,
    decide(state, { params: { job } }) {
      const wasAsked = queue.view(job)?.cancelRequested;
      const became = queue.cancel(job);
      if (became === "refused") throw refuse("job_conflict", { job });
      const view = queue.view(job) ?? recall.job(state, job);
      if (!view) throw refuse("not_found");
      return { changed: became === "asked" && !wasAsked, body: { job: view } };
    },
    answer() { throw new Error("a cancelled job leaves no event with the key of its command"); },
  };
}
