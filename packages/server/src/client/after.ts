// SPDX-License-Identifier: AGPL-3.0-only

// Which copies an event makes out of date: the table of events.md 9 as data. test/client/after.test.ts compares the two.

import type { EventType } from "@keraia/schema";
import type { Affected, LedgerEvent, Ok, OperationId, Params, QueryOperation } from "../contract/index.ts";

/** Queries whose answer names the position of the ledger it was made at. */
export type ViewOperation = { [Op in QueryOperation]: Ok<Op> extends { cursor: string } ? Op : never }[QueryOperation];

const NOTHING: readonly ViewOperation[] = [];
const TEXT: readonly ViewOperation[] = ["renderDocument", "getClaim"];

/** An event type of a later version is not in here. Then every copy may be out of date. */
export const AFTER: Readonly<Record<EventType, readonly ViewOperation[]>> = {
  "project.initialized": NOTHING, "handle.issued": NOTHING, "bibkey.assigned": NOTHING, "probe.recorded": NOTHING, "bibliography.recorded": NOTHING,
  "config.recorded": ["getProject", "getSettings"], "policy.recorded": ["getProject", "getSettings"], "glossary.updated": ["getProject", "getSettings"],
  // Before this event there is no such document.
  "document.created": ["listDocuments", "getDocument", "renderDocument"],
  "document.branch_selected": ["getDocument", "renderDocument"],
  "plan.recorded": ["getPlan", "listSessionItems"],
  "plan.confirmed": ["getPlan", "getSession"],
  "session.started": ["listSessions"], "session.branched": ["listSessions"],
  "session.paused": ["getSession", "listSessionItems"], "session.resumed": ["getSession"], "session.ended": ["getSession"],
  "escalation.raised": ["getSession", "listSessionItems"], "escalation.answered": ["getSession", "listSessionItems"],
  "context.epoch_started": ["listSessionItems"], "input.received": ["listSessionItems"], "assistant.visible": ["listSessionItems"], "tool.called": ["listSessionItems"],
  "model.requested": ["listSessionItems"], "model.responded": NOTHING,
  "tool.completed": ["listSessionItems"], "tool.failed": ["listSessionItems"], "tool.denied": ["listSessionItems"],
  "exec.started": ["listShellRuns"], "exec.completed": ["listShellRuns", "getWorkspace"],
  "workspace.written": ["getWorkspace"], "workspace.observed": ["getWorkspace"],
  "search.performed": ["getSearch"],
  "source.registered": ["listSources"], "source.merged": ["listSources"],
  "snapshot.stored": ["getSource"], "snapshot.extracted": ["getSource"], "fragments.segmented": ["getSource"],
  "claim.asserted": ["renderDocument"], "claim.revised": TEXT, "claim.retracted": TEXT,
  "claim.parked": ["getClaim"], "claim.escalated": ["getClaim"],
  "check.recorded": ["getSource"],
  "audit.started": ["getDocument"], "audit.completed": ["getDocument"], "document.submitted": ["getDocument"], "document.built": ["getDocument"], "release.started": ["getDocument"],
  "release.gated": ["getRelease"], "release.sampled": ["getRelease"], "release.signed": ["getRelease", "getDocument"],
  "bundle.exported": ["getDocument", "getRelease"],
  "queue.item_created": ["listQueue"],
  "human.decided": ["listQueue", "getClaim", "getSettings", "getProject"],
  "ledger.lock_recovered": NOTHING, "ledger.recovered": NOTHING,
};

/** After these an open release may have become `stale` (® in the table). */
export const STALES_RELEASE: ReadonlySet<string> = new Set<EventType>([
  "config.recorded", "policy.recorded", "glossary.updated", "document.branch_selected", "claim.asserted", "claim.revised", "claim.retracted", "check.recorded",
  "audit.started", "audit.completed", "document.submitted", "document.built", "release.started", "human.decided",
]);

/** They show labels, so whatever `affected` names is in one of these. */
const LABELLED: ReadonlySet<ViewOperation> = new Set<ViewOperation>(["listDocuments", "getDocument", "renderDocument", "listClaims", "getClaim", "listQueue", "getRelease"]);
/** Parameters that an event names as well. One about another claim does not concern the copy of this one. */
const NAMED = ["session", "document", "claim", "source", "release"] as const;
type Names = Readonly<Partial<Record<(typeof NAMED)[number], unknown>>>;

export function concerns({ operation, params }: { operation: ViewOperation; params: Partial<Params<OperationId>> }, event: LedgerEvent): boolean {
  const asked = params as Names;
  if (event.affected && LABELLED.has(operation) && isNamed(event.affected, asked)) return true;
  if (operation === "getRelease" && STALES_RELEASE.has(event.type)) return true;
  const reads = Object.hasOwn(AFTER, event.type) ? AFTER[event.type as EventType] : undefined;
  if (!reads) return true;
  const { target, ...data } = event.data as Names & { target?: Names };
  const said: Names = { ...target, ...data, ...(event.session !== undefined && { session: event.session }) };
  return reads.includes(operation) && NAMED.every((name) => asked[name] === undefined || said[name] === undefined || asked[name] === said[name]);
}

const isNamed = ({ claims, more }: Affected, { claim, document }: Names): boolean =>
  more || claims.some((named) => (claim === undefined || named.claim === claim) && (document === undefined || named.document === document));
