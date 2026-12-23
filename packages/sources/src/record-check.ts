// SPDX-License-Identifier: AGPL-3.0-only

import { basename } from "node:path";
import { BlobStore, KERNEL_ACTOR, Ledger, type Runtime, ensureDirectory, jcs, newUlid } from "@keraia/kernel/core";
import type { ProjectPaths } from "@keraia/kernel/project";
import type { CheckDraft } from "@keraia/kernel/registry";
import type { LedgerEvent, NewEvent } from "@keraia/schema";
import { type ParsedBibliography, bibliographyRecord } from "./bibliography.ts";

/**
 * Writes the finished check into a ledger of its own, laid out like that of a project: `checks` has those of every entry, in the order of the file. All events are written at
 * once, so a ledger of a check is complete or not there, and an interrupted check leaves none that looks like a result.
 */
export function recordCheck(paths: ProjectPaths, { path, bibliography, checks, answers, runtime }: { path: string; bibliography: ParsedBibliography; checks: readonly CheckDraft[][]; answers: BlobStore; runtime: Runtime }): readonly LedgerEvent[] {
  ensureDirectory(paths.blobs, runtime.sync);
  const blobs = new BlobStore(paths.blobs, runtime);
  const bodies = checks.flat().flatMap(({ responses }) => responses ?? []).flatMap((response) => (response.fetch.outcome !== "undetermined" && response.fetch.body ? [response.fetch.body] : []));
  for (const body of new Map(bodies.map((one) => [one.sha256, one])).values()) blobs.put(answers.get(body), body);
  const { facts, entries } = bibliographyRecord(bibliography);
  const id = newUlid(runtime);
  const recorded = checks.flatMap((drafts, entry) => drafts.map((draft): NewEvent => ({ type: "check.recorded", actor: KERNEL_ACTOR, doc: null, data: { check: newUlid(runtime), target: { bibliography: id, entry }, ...draft } })));
  const ledger = Ledger.create(paths.ledger, [
    { type: "project.initialized", actor: KERNEL_ACTOR, data: { kind: "check-bib", name: basename(path), format: "keraia/ledger@1" } },
    { type: "bibliography.recorded", actor: KERNEL_ACTOR, data: { bibliography: id, ...facts, entries: blobs.put(jcs(entries), { class: "public" }) } },
    ...recorded,
    { type: "session.ended", actor: KERNEL_ACTOR, doc: null, data: { reason: "completed" } },
  ], { runtime });
  ledger.close();
  return ledger.events;
}
