// SPDX-License-Identifier: AGPL-3.0-only

import type { Jobs, State } from "@keraia/host";
import type { Ulid } from "@keraia/schema";
import type { Job } from "../contract/index.ts";

/** JOB, as the other modules of the server see it. */
export interface ServerJobs extends Jobs {
  /**
   * A running or recently finished job, or `undefined`. With `state` also an audit or a gate that only the ledger still
   * knows, so that the answer to an old key can name it: one that an earlier process did not finish is `interrupted`.
   * Never with a result: only `getJob` shows that.
   */
  view(job: Ulid, state?: State): Job | undefined;
  /** For `getProject`: queued and running jobs. */
  active?(): readonly Job[];
  /**
   * For a module whose answers name a job by an event of the ledger that JOB does not know itself. `find` gives that job
   * as it has ended, with its result, so that whoever got the ID can read it at any time (JOB-01).
   */
  recall?(find: (state: State, job: Ulid) => Job | undefined): void;
}
