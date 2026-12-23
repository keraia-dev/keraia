// SPDX-License-Identifier: AGPL-3.0-only

import type {
  Actor, BlobRef, ClaimKind, ClaimRef, EventData, FragmentRecord, Handle, LedgerEvent, Policy, RoleBinding, Sha256, Slug, SourceId, Ulid,
} from "@keraia/schema";
import { type HandleEntry, type Projection, handleIndex } from "../core/index.ts";
import { type WorkHistory, workHistory } from "../workspace/history.ts";

export type ClaimContent = Pick<EventData<"claim.asserted">, "kind" | "cm" | "ir" | "evidence" | "premises" | "traces" | "line">;
type ClaimEvent = LedgerEvent<"claim.asserted" | "claim.revised" | "claim.retracted" | "claim.parked" | "claim.escalated" | "escalation.answered">;

export interface SessionFacts {
  document: Slug;
  /** Where the history of the session continues, and up to which event. */
  parent?: { session: Ulid; seq: number };
  /** Set for a conversation: who asked, and where in its history. */
  asker?: { session: Ulid; seq: number };
  /** Families of the models that answered in it. Only for a conversation. */
  families?: ReadonlySet<string>;
  policy?: Sha256;
  auditor?: RoleBinding;
  prompts?: EventData<"session.started">["prompts"];
}
export interface SnapshotFacts extends Omit<EventData<"snapshot.stored">, "content" | "attempts" | "degraded"> {
  /** Whether text that a reader cannot see was left out of the extraction. */
  hidden: boolean;
}
export interface TextFacts { text: BlobRef; structure: BlobRef }
/** With the snapshot and the text as they stood when the table was recorded: the same file may be stored again later, as another work. */
export interface FragmentFacts { record: FragmentRecord; snapshot: Sha256; facts: SnapshotFacts; text: Sha256; refs?: TextFacts; seq: number }

export type PlanSignature = LedgerEvent<"human.decided"> & { data: { decision: "sign_plan" } };

/**
 * Everything the document kernel needs to know from the ledger, for all documents and branches together.
 * What belongs to one branch is chosen later, by `DocumentView`.
 */
export interface DocumentState {
  handles: Map<Handle, HandleEntry>;
  sessions: Map<Ulid, SessionFacts>;
  /** With the plan that the title was taken from. */
  documents: Map<Slug, { title: string; language: string; plan: Ulid }>;
  plans: Map<Ulid, EventData<"plan.recorded">>;
  confirmations: LedgerEvent<"plan.confirmed">[];
  planSignatures: PlanSignature[];
  policies: Map<Sha256, Policy>;
  glossary: LedgerEvent<"glossary.updated">[];
  snapshots: Map<Sha256, SnapshotFacts>;
  /** Extracted texts by hash, with the structure found in them. */
  texts: Map<Sha256, TextFacts>;
  fragments: Map<Ulid, FragmentFacts>;
  sources: Map<SourceId, EventData<"source.registered">>;
  merged: Map<SourceId, SourceId>;
  /** Where a work got the last of its names. What was asked before that was not asked about all of them. */
  named: Map<SourceId, number>;
  bibkeys: Map<SourceId, string>;
  traces: Map<Ulid, LedgerEvent<"search.performed">>;
  claimDocuments: Map<Ulid, Slug>;
  claimEvents: Map<Slug, ClaimEvent[]>;
  /** By claim, or by source for checks about a source. */
  checks: Map<string, LedgerEvent<"check.recorded">[]>;
  decisions: Map<Ulid, LedgerEvent<"human.decided">[]>;
  audits: LedgerEvent<"audit.started">[];
  auditEnds: Map<Ulid, LedgerEvent<"audit.completed">>;
  runs: LedgerEvent<"exec.completed">[];
  commands: LedgerEvent<"exec.started">[];
  /** Every version of the files in `work/`, and who has made it. */
  work: WorkHistory;
  /** The first change by somebody else that no version shows, because the file was too large. */
  unlisted: number;
  /** By document and path: hashes of everything that was ever built there. */
  outputs: Map<Slug, Map<string, Set<Sha256>>>;
}

const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

const aboutClaim = (state: DocumentState, event: LedgerEvent<"claim.revised" | "claim.retracted" | "claim.parked" | "claim.escalated">) => {
  const document = state.claimDocuments.get(event.data.claim);
  if (document !== undefined) push(state.claimEvents, document, event);
};

/** Pure function of the ledger, so `verify` gets the same state from a bundle. */
export const documentState: Projection<DocumentState> = {
  init: () => ({
    handles: handleIndex.init(), sessions: new Map(), documents: new Map(), plans: new Map(), confirmations: [], planSignatures: [], policies: new Map(), glossary: [],
    snapshots: new Map(), texts: new Map(), fragments: new Map(), sources: new Map(), merged: new Map(), named: new Map(), bibkeys: new Map(), traces: new Map(),
    claimDocuments: new Map(), claimEvents: new Map(), checks: new Map(), decisions: new Map(), audits: [], auditEnds: new Map(), runs: [], commands: [], work: workHistory.init(), unlisted: Infinity, outputs: new Map(),
  }),
  on: {
    "handle.issued": (state, event) => handleIndex.on["handle.issued"]!(state.handles, event),
    "policy.recorded": (state, { data }) => { state.policies.set(data.hash, data.policy); },
    "glossary.updated": (state, event) => { state.glossary.push(event); },
    "document.created": (state, { data }) => { state.documents.set(data.document, { title: data.title, language: data.language, plan: data.plan }); },

    "plan.recorded": (state, { data }) => { state.plans.set(data.plan, data); },
    "plan.confirmed": (state, event) => { state.confirmations.push(event); },
    "session.branched": (state, { seq, session, data }) => {
      // The question itself stands right before this event in the history of the one who asked, and its answer behind it.
      if (session) state.sessions.set(session, { document: data.document, parent: { session: data.parent, seq: data.from }, ...(data.asked !== undefined && { asker: { session: data.parent, seq } }) });
    },
    "session.started": (state, { session, data }) => {
      if (!session) return;
      const { parent = data.continues, asker } = state.sessions.get(session) ?? {};
      state.sessions.set(session, { document: data.document, ...(parent && { parent }), ...(asker && { asker }), policy: data.policy, auditor: data.roles.auditor, prompts: data.prompts });
    },
    "model.responded": (state, { session, data }) => {
      const facts = session === undefined ? undefined : state.sessions.get(session);
      if (facts?.asker && data.outcome === "ok") facts.families = new Set([...facts.families ?? [], data.family]);
    },
    // The first one counts: people sign claims under its ID, and a later event must not exchange what they have seen.
    "search.performed": (state, event) => { if (!state.traces.has(event.data.trace)) state.traces.set(event.data.trace, event); },
    "source.registered": (state, { seq, data }) => {
      const known = state.sources.get(data.source)?.aliases;
      if (!known || data.aliases.some((alias) => !known.includes(alias))) state.named.set(data.source, seq);
      state.sources.set(data.source, data);
    },
    "source.merged": (state, { seq, data }) => { state.merged.set(data.from, data.into); state.named.set(data.into, seq); },
    "bibkey.assigned": (state, { data }) => { state.bibkeys.set(data.source, data.key); },
    "snapshot.stored": (state, { data: { content, attempts: _attempts, degraded: _degraded, ...facts } }) => {
      // The same bytes may be filed under another source, and nobody extracts them twice.
      state.snapshots.set(content.sha256, { ...facts, hidden: state.snapshots.get(content.sha256)?.hidden ?? false });
    },
    "snapshot.extracted": (state, { data }) => {
      if (data.outcome !== "ok") return;
      state.texts.set(data.text.sha256, { text: data.text, structure: data.structure });
      const snapshot = state.snapshots.get(data.snapshot);
      if (snapshot) snapshot.hidden = (data.hidden?.elements ?? 0) > 0;
    },
    "fragments.segmented": (state, { seq, data: { snapshot, text, fragments } }) => {
      const [facts, refs] = [state.snapshots.get(snapshot), state.texts.get(text)];
      if (facts) for (const record of fragments) state.fragments.set(record.id, { record, snapshot, facts, text, ...(refs && { refs }), seq });
    },
    "claim.asserted": (state, event) => {
      state.claimDocuments.set(event.data.claim, event.data.document);
      push(state.claimEvents, event.data.document, event);
    },
    "claim.revised": aboutClaim,
    "claim.retracted": aboutClaim,
    "claim.parked": aboutClaim,
    "claim.escalated": aboutClaim,
    "escalation.answered": (state, event) => { for (const events of state.claimEvents.values()) events.push(event); },
    "check.recorded": (state, event) => {
      const { target } = event.data;
      const key = "claim" in target ? target.claim : "source" in target ? target.source : null;
      if (key) push(state.checks, key, event);
    },
    "human.decided": (state, event) => {
      if ("claim" in event.data) push(state.decisions, event.data.claim, event);
      else if (event.data.decision === "sign_plan") state.planSignatures.push(event as PlanSignature);
    },
    "exec.started": (state, event) => { state.commands.push(event); },
    "exec.completed": (state, event) => {
      state.runs.push(event);
      workHistory.on["exec.completed"]!(state.work, event);
    },
    "workspace.written": (state, event) => workHistory.on["workspace.written"]!(state.work, event),
    "workspace.observed": (state, event) => {
      workHistory.on["workspace.observed"]!(state.work, event);
      // What is found after a crash may come from the command that it interrupted.
      if (event.data.run === undefined && event.data.changesOmitted) state.unlisted = Math.min(state.unlisted, event.seq);
    },
    "audit.started": (state, event) => { state.audits.push(event); },
    "audit.completed": (state, event) => { state.auditEnds.set(event.data.audit, event); },
    "document.built": (state, { data }) => {
      const known = state.outputs.get(data.document) ?? new Map<string, Set<Sha256>>();
      state.outputs.set(data.document, known);
      for (const { path, content } of data.files) known.set(path, (known.get(path) ?? new Set()).add(content.sha256));
    },
  },
};

export type ClaimStatus = "active" | "retracted" | "parked" | "escalated";

export interface ClaimVersion extends ClaimRef {
  /** Position and hash of the event that recorded this version; a decision of a person names the hash. */
  seq: number;
  hash: Sha256;
  author: Actor;
  postAudit: boolean;
  slot: "heading" | "body";
  content: ClaimContent;
}

export interface ClaimRecord {
  id: Ulid;
  handle: Handle | null;
  section: Slug;
  slot: "heading" | "body";
  paragraph: number;
  ord: number;
  versions: ClaimVersion[];
  current: ClaimVersion;
  /** Changes of state in ledger order; the first is the assertion. */
  states: { seq: number; state: ClaimStatus; escalation?: Ulid }[];
  state: ClaimStatus;
}

export const contentOf = ({ kind, cm, ir, evidence, premises, traces, line }: ClaimContent): ClaimContent => ({ kind, cm, ir, evidence, ...(premises && { premises }), ...(traces && { traces }), line });
export const hasEvidence = (kind: ClaimKind): boolean => kind === "quote" || kind === "paraphrase";
