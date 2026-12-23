// SPDX-License-Identifier: AGPL-3.0-only

import { presentOf, releasesState, sign } from "@keraia/host";
import type { LedgerEvent } from "@keraia/schema";
import type { CommandHandler, Core } from "../ports/index.ts";
import { finishRelease, finishedJob } from "./finish.ts";

type Signed = LedgerEvent<"release.signed">;

/** The signature under a release. Everything it covers is compared again in the command itself, right before it is recorded. */
export function signRelease(core: Core): CommandHandler<"signRelease"> {
  const { jobs, site, clock } = core;
  const isRunning = (job: string) => ["queued", "running"].includes(jobs.view(job)?.state ?? "");
  return {
    decide(tx, { params: { release }, body, actor }) { sign(tx, release, body, actor, presentOf(site.root, clock), isRunning); },
    committed(events) { jobs.start(finishRelease(core, signedIn(events))); },
    answer(events, state) {
      const { id, ts, data: { release, ir } } = signedIn(events);
      const record = state.of(releasesState).releases.get(release)!;
      return { release: { release, state: "signed", documentHash: ir, gatedAt: record.gate!.gated.ts, signedAt: ts }, job: jobs.view(id, state) ?? finishedJob(record) };
    },
  };
}

const signedIn = (events: readonly LedgerEvent[]): Signed => events.find((event): event is Signed => event.type === "release.signed")!;
