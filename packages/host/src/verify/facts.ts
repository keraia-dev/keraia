// SPDX-License-Identifier: AGPL-3.0-only

// What the checks of support need to know from the ledger beyond the documents themselves: audits with what was
// answered in them, submissions, and the head of the active branch of each document.

import type { Projection } from "@keraia/kernel/core";
import { DocumentView, type ReadText, documentState } from "@keraia/kernel/document";
import type { ClaimRef, DocumentId, LedgerEvent, RoleBinding, Sha256, Slug, Ulid } from "@keraia/schema";
import type { State } from "../ports.ts";

export type CheckEvent = LedgerEvent<"check.recorded">;
export type ProbeEvent = LedgerEvent<"probe.recorded">;

export interface Audit {
  readonly started: LedgerEvent<"audit.started">;
  readonly checks: CheckEvent[];
  readonly probes: ProbeEvent[];
  ended?: LedgerEvent<"audit.completed">;
}

export interface VerifyState {
  /** By `audit.started.data.audit`, in the order of their start. */
  audits: Map<Ulid, Audit>;
  /** The audit that runs or was cut off. There is one at a time for each document. */
  open: Map<DocumentId, Audit>;
  /** Of every branch. */
  submitted: Map<Slug, LedgerEvent<"document.submitted">[]>;
  gates: Map<Slug, LedgerEvent<"release.started">>;
  /** The last session of the active branch (EVENTS.md, "Sessions and branches"). */
  heads: Map<Slug, Ulid>;
  /** Under which ID the ledger keeps the events of a document. */
  docs: Map<Slug, DocumentId>;
  /** Who checks support in a session. */
  checkers: Map<Ulid, RoleBinding>;
  /** Calls whose family only the configuration vouches for, and the names of these families. */
  declared: Set<Ulid>;
  declaredFamilies: Set<string>;
}

export const verifyState: Projection<VerifyState> = {
  init: () => ({ audits: new Map(), open: new Map(), submitted: new Map(), gates: new Map(), heads: new Map(), docs: new Map(), checkers: new Map(), declared: new Set(), declaredFamilies: new Set() }),
  on: {
    "session.started": ({ checkers, heads, docs }, { session, doc, data: { document, continues, roles } }) => {
      if (!session) return;
      if (doc) docs.set(document, doc);
      checkers.set(session, roles.checker);
      const head = heads.get(document);
      if (head === undefined || head === continues?.session) heads.set(document, session);
    },
    "document.branch_selected": ({ heads }, { data }) => { heads.set(data.document, data.branch); },
    "document.submitted": ({ submitted }, event) => { submitted.set(event.data.document, [...(submitted.get(event.data.document) ?? []), event]); },
    "release.started": ({ gates }, event) => { gates.set(event.data.document, event); },
    "model.responded": ({ declared, declaredFamilies }, { data }) => {
      if (data.outcome !== "ok" || !data.familyDeclared) return;
      declared.add(data.call);
      declaredFamilies.add(data.family);
    },
    "audit.started": ({ audits, open }, event) => {
      const audit: Audit = { started: event, checks: [], probes: [] };
      audits.set(event.data.audit, audit);
      if (event.doc) open.set(event.doc, audit);
    },
    "check.recorded": ({ open }, event) => { if (event.data.code === "M-SUPPORT-AUDIT" && event.doc) open.get(event.doc)?.checks.push(event); },
    "probe.recorded": ({ audits }, event) => { audits.get(event.data.audit)?.probes.push(event); },
    "audit.completed": ({ audits, open }, event) => {
      const audit = audits.get(event.data.audit);
      if (audit) audit.ended = event;
      if (event.doc) open.delete(event.doc);
    },
  },
};

/** The document as one session sees it. Texts are needed only for questions; labels and verdicts follow from the ledger alone. */
export const viewIn = (state: State, session: Ulid, read: ReadText = () => undefined): DocumentView => new DocumentView(state.of(documentState), session, read);

/** The last time the document was handed in, as this branch has it. */
export const submissionIn = (state: State, view: DocumentView): LedgerEvent<"document.submitted"> | undefined =>
  state.of(verifyState).submitted.get(view.document)?.findLast((event) => view.has(event));

/** The document as its active branch has it, or `undefined` if no session ever worked on it. */
export function activeView(state: State, document: Slug, read?: ReadText): DocumentView | undefined {
  const head = state.of(verifyState).heads.get(document);
  return head === undefined ? undefined : viewIn(state, head, read);
}

/**
 * The session under which a result about a version is recorded. A session that goes on with an earlier one sees of it only
 * what came before, so a result that arrives later belongs to the head of the active branch, if that has the version. A
 * verdict belongs there only if the branch has the audit as well, because otherwise it is an audit of another one.
 */
export function homeOf(state: State, session: Ulid, { claim, version }: ClaimRef, hash: Sha256, audit?: LedgerEvent<"audit.started">): Ulid {
  const head = state.of(verifyState).heads.get(state.of(documentState).sessions.get(session)!.document)!;
  if (head === session) return session;
  const view = viewIn(state, head);
  return (!audit || view.has(audit)) && view.claims.get(claim)?.versions.some((known) => known.version === version && known.hash === hash) ? head : session;
}
