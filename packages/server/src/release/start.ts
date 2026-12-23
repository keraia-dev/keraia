// SPDX-License-Identifier: AGPL-3.0-only

import { type Gates, activeHead, differing, readPolicyFile, releasesState, sessionsState, standingOf, verifyState } from "@keraia/host";
import { DocumentView, documentState } from "@keraia/kernel/document";
import type { LedgerEvent } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { Job } from "../contract/index.ts";
import { type CommandHandler, type Core, parseCursor } from "../ports/index.ts";

type Started = LedgerEvent<"release.started">;

/** Starts the gate. Its `release.started` is in the ledger before anybody is asked or paid, so no run goes unseen. */
export function startRelease(gates: Gates, { jobs, site }: Pick<Core, "jobs" | "site">): CommandHandler<"startRelease"> {
  const received = (site.received && parseCursor(site.received.until)?.seq) ?? -1;
  return {
    decide(tx, { params: _, body: { document }, actor }) {
      const { documents } = tx.of(documentState);
      if (!documents.has(document)) throw refuse("not_found");
      const running = jobs.admit("release_gate", document, document);
      if (running !== undefined) {
        const { releases, last } = tx.of(releasesState);
        return { changed: false, body: { release: releases.get(last.get(document)!)!.id, job: jobs.view(running)! } };
      }
      const head = activeHead(tx.of(sessionsState), document)!;
      const view = new DocumentView(tx.of(documentState), head.id, () => undefined);
      const submitted = tx.of(verifyState).submitted.get(document);
      if (!submitted || !view.has(submitted)) throw refuse("nothing_submitted");
      if (standingOf(head, received).state === "running") throw refuse("session_busy", { session: head.id });
      checkPolicy(view, site.root);
      gates.open(tx, view, actor);
      return undefined;
    },
    committed(events) { jobs.start(gates.request(startedIn(events))); },
    answer(events, state) {
      const started = startedIn(events);
      return { release: started.data.release, job: jobs.view(started.id, state) ?? unknownJob(started) };
    },
  };
}

const startedIn = (events: readonly LedgerEvent[]): Started => events.find((event): event is Started => event.type === "release.started")!;

/**
 * A session keeps the policy with which it began, and every label rests on it. A file that says something else cannot hold
 * for this text, and a gate that looks away would let a stricter rule pass unseen (RELEASE-07).
 */
function checkPolicy(view: DocumentView, root: string): void {
  const file = readPolicyFile(root);
  if ("problem" in file) throw refuse("settings_invalid", { fields: [file.problem] });
  if (file.hash === view.policyHash) return;
  const isMissing = new Set(file.filledIn);
  const fields = differing(file.policy, view.policy).map((path) => ({
    path, problem: `${isMissing.has(path) ? "is not in policy.toml, so the kernel uses its own value, which" : ""} differs from the policy with which the session of this document began; a new session takes the present one`.trim(),
  }));
  throw refuse("settings_invalid", { fields });
}

/** Between the commit and the start of the job nobody else runs, so this is only for a job that was forgotten since. */
const unknownJob = ({ id, ts, data: { document } }: Started): Job =>
  ({ job: id, kind: "release_gate", state: "interrupted", revision: 1, document, createdAt: ts, startedAt: ts, cancelRequested: false });
