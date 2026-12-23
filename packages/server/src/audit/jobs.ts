// SPDX-License-Identifier: AGPL-3.0-only

import { type State, verifyState } from "@keraia/host";
import type { Slug } from "@keraia/schema";
import type { Job } from "../contract/index.ts";

type Audit = NonNullable<ReturnType<ReturnType<typeof verifyState.init>["audits"]["get"]>>;

/** The last audit that came to its end. */
export const lastCompleted = (state: State, document: Slug): Audit | undefined =>
  [...state.of(verifyState).audits.values()].findLast(({ started, ended }) => started.data.document === document && ended?.data.outcome === "completed");

/** What the ledger still knows of the job of an audit after the process that ran it has ended or forgotten it. */
export const jobOf = ({ started, ended }: Audit): Job => ({
  job: started.id, kind: "audit", document: started.data.document, revision: 1, state: ended?.data.outcome === "completed" ? "succeeded" : "interrupted",
  createdAt: started.ts, startedAt: started.ts, ...(ended && { endedAt: ended.ts }), cancelRequested: false,
});
