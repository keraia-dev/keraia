// SPDX-License-Identifier: AGPL-3.0-only

// What of all that a signature would cover has changed since some event. The hash of the document alone says little: a
// rejected claim, a source under another ID or a new term of the glossary leave it as it was (RELEASE-01, RELEASE-02).

import { hashJson } from "@keraia/kernel/core";
import { ALGORITHMS, type DocumentState, type DocumentView, documentIr, documentState, labelClaims, labelsOf } from "@keraia/kernel/document";
import { releaseObligations } from "@keraia/kernel/release";
import type { LedgerEvent, Sha256, SourceId, Ulid } from "@keraia/schema";
import type { State } from "../ports.ts";
import { activeView } from "../verify/facts.ts";
import { type ReleaseRecord, releasesState } from "./state.ts";

export type StaleReason = "document_changed" | "branch_changed" | "decision_changed" | "check_changed" | "auditor_changed" | "policy_changed" | "glossary_changed" | "program_changed" | "too_old";

/** After this the answers of the registries about retractions are too old to sign on (RELEASE-04). */
export const GATE_HOLDS_MS = 24 * 3_600_000;

/** What the ledger does not say. */
export interface Present {
  /** By the wall clock, like the times in the ledger. */
  readonly now: number;
  /** Hash of policy.toml as it is on the drive. `undefined` if the file is not valid. */
  readonly policy: Sha256 | undefined;
}

type SourceChecks = readonly LedgerEvent<"check.recorded">[];

/** Whether the text of a document, or the session that a signature would name, is another one than at `since`. */
export function textChanged(state: State, view: DocumentView, since: number): boolean {
  const { began, selected } = state.of(releasesState);
  return (began.get(view.session) ?? -1) > since || (selected.get(view.document) ?? -1) > since
    || (state.of(documentState).claimEvents.get(view.document) ?? []).some((event) => event.seq > since && view.has(event) && ["claim.asserted", "claim.revised", "claim.retracted"].includes(event.type));
}

/** Changes that no obligation asks for, so they also void a gate that is under way. */
export function groundChange(state: State, view: DocumentView, since: number, { policy }: Present): StaleReason | undefined {
  const { auditor, selected } = state.of(releasesState);
  if ((selected.get(view.document) ?? -1) > since) return "branch_changed";
  if (policy !== view.policyHash) return "policy_changed";
  if (state.of(documentState).glossary.some((event) => event.seq > since && view.has(event))) return "glossary_changed";
  if (auditor.seq > since) return "auditor_changed";
  return textChanged(state, view, since) ? "document_changed" : undefined;
}

/** Decisions of people about the text or the plan after `since`. */
export const decisionsSince = ({ decisions }: Readonly<DocumentState>, view: DocumentView, since: number): Ulid[] =>
  [...view.claims.keys()].filter((claim) => decisions.get(claim)?.some((event) => event.seq > since && view.has(event)));

const outcomeOf = ({ data }: LedgerEvent<"check.recorded">): string => hashJson([data.verdict, "reason" in data ? (data.reason ?? null) : null, [...data.flags].sort()]);

/** Works that the text rests on: the IDs that its passages were filed under, and those that they go by now. */
export function citedSources(view: DocumentView): Map<SourceId, SourceId> {
  return new Map([...view.claims.values()].filter(({ state }) => state !== "retracted").flatMap(({ current }) => current.content.evidence.flatMap(({ fragment }) => {
    const found = view.fragment(fragment);
    return found ? [[found.facts.source, found.source] as const, [found.source, found.source] as const] : [];
  })));
}

/** Results about these works after `since` that say something else than the one before. */
export function newFindings(view: DocumentView, sources: Iterable<SourceId>, since: number): SourceChecks {
  return [...new Set(sources)].flatMap((source) => {
    const last = new Map<string, string>();
    return (view.state.checks.get(source) ?? []).filter((event) => {
      if (event.actor.kind !== "kernel") return false;
      const { code, target } = event.data;
      // Whether a copy is the work that it is taken for is said of each copy, everything else of the work.
      const [key, outcome] = [code === "D-SNAPSHOT-ID" && "snapshot" in target ? `${code} ${target.snapshot}` : code, outcomeOf(event)];
      const isNew = last.get(key) !== outcome;
      last.set(key, outcome);
      return isNew && event.seq > since;
    });
  });
}

const hasLabelsOf = ({ data }: LedgerEvent<"document.built">, view: DocumentView, statuses: Parameters<typeof labelsOf>[1]): boolean => hashJson(labelsOf(documentIr(view), statuses)) === hashJson(data.labels);

/**
 * Whether the document is still what its last signature is about. The hash alone does not say so: a retraction takes a
 * sentence out of the text and leaves the hash as it was (RELEASE-12).
 */
export function isReleased(state: State, view: DocumentView, statuses: Parameters<typeof labelsOf>[1]): boolean {
  const { signed, gate } = [...state.of(releasesState).releases.values()].findLast((release) => release.signed && release.document === view.document) ?? {};
  return signed !== undefined && signed.data.ir === hashJson(documentIr(view)) && gate?.built !== undefined && hasLabelsOf(gate.built, view, statuses);
}

/** Why the last gate of a release says nothing about the present any more. For one that found everything in order. */
function changeSince(state: State, { id, document, gate }: ReleaseRecord, present: Present): StaleReason | undefined {
  const { gated, built } = gate!;
  const [view, since] = [activeView(state, document), gated.seq];
  if (!view) return "branch_changed";
  const ground = groundChange(state, view, since, present);
  if (ground) return ground;
  const ir = documentIr(view);
  if (hashJson(ir) !== gated.data.ir) return "document_changed";
  // A gate whose build is not in the ledger proves nothing.
  if (!built || Object.entries(ALGORITHMS).some(([name, id]) => built.data.algorithms[name] !== id)) return "program_changed";
  const [documents, { settled, records, merged }] = [state.of(documentState), state.of(releasesState)];
  const isAbout = (data: LedgerEvent<"human.decided">["data"]) => (data.decision === "sign_plan" ? view.policy.human.sign_plan && documents.plans.get(data.plan)?.document === document : data.decision === "acknowledge" && data.release === id);
  if (decisionsSince(documents, view, since).length > 0 || [...settled.values()].some(({ seq, data }) => seq > since && isAbout(data))) return "decision_changed";
  const isLater = (seq: number | undefined): boolean => seq !== undefined && seq > since;
  if ([...citedSources(view)].some(([filed, source]) => isLater(merged.get(filed)) || isLater(merged.get(source)) || isLater(records.get(source)?.seq))) return "check_changed";
  // Another audit is another word on how much the auditor notices, whatever it was about.
  if (newFindings(view, citedSources(view).keys(), since).length > 0 || [...documents.auditEnds.values()].some((end) => end.seq > since && documents.audits.some(({ data }) => data.audit === end.data.audit && data.document === document))) return "check_changed";
  if (!hasLabelsOf(built, view, labelClaims(view))) return "check_changed";
  const open = releaseObligations({ of: (projection) => state.of(projection), read: () => undefined, branch: view.session, release: id, at: gated.ts });
  if (open.length > 0) return "check_changed";
  const age = present.now - Date.parse(gated.ts);
  return age >= 0 && age < GATE_HOLDS_MS ? undefined : "too_old";
}

export type ReleaseState = "running" | "blocked" | "ready" | "stale" | "signed" | "interrupted";
export interface Standing { readonly state: ReleaseState; readonly staleReason?: StaleReason }

/** Where a release stands. `isRunning`: whether the job of its last start is still there. */
export function standingOfRelease(state: State, record: ReleaseRecord, present: Present, isRunning: (job: Ulid) => boolean): Standing {
  const { started, gate, signed } = record;
  if (signed) return { state: "signed" };
  if (!gate || started.seq > gate.gated.seq) return { state: isRunning(started.id) ? "running" : "interrupted" };
  const { outcome, obligations } = gate.gated.data;
  if (outcome === "ready") {
    const staleReason = changeSince(state, record, present);
    return staleReason ? { state: "stale", staleReason } : { state: "ready" };
  }
  if (obligations.length > 0) return { state: "blocked" };
  return overtaken(state, record, present);
}

/** A gate that ends without a verdict was overtaken by a change, which the ledger still shows. */
function overtaken(state: State, { document, gate }: ReleaseRecord, present: Present): Standing {
  const [view, since] = [activeView(state, document), gate!.started.seq];
  if (!view) return { state: "stale", staleReason: "branch_changed" };
  const ground = groundChange(state, view, since, present);
  if (ground) return { state: "stale", staleReason: ground };
  if (decisionsSince(state.of(documentState), view, since).length > 0) return { state: "stale", staleReason: "decision_changed" };
  return { state: "stale", staleReason: "check_changed" };
}
