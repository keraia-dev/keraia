// SPDX-License-Identifier: AGPL-3.0-only

// What the answers need from the ledger beyond the documents themselves, folded once for all of them. It keeps the
// events and never a text, a label or a count that a later event could change.

import type { Projection } from "@keraia/kernel/core";
import { EVENT_TYPES, type EventType, type Handle, type HandleTarget, type LedgerEvent, type Sha256, type Slug, type SourceId, type Ulid } from "@keraia/schema";
import type { ToolRefs } from "../contract/index.ts";

type Of<T extends EventType> = LedgerEvent<T>;

export interface ToolFact {
  readonly called: Of<"tool.called">;
  ended?: Of<"tool.completed" | "tool.failed" | "tool.denied">;
  refs: ToolRefs;
}

/** An entry of the conversation, by the event that began it. */
export type ItemFact =
  | { readonly kind: "input"; readonly event: Of<"input.received"> }
  | { readonly kind: "message"; readonly event: Of<"assistant.visible"> }
  | { readonly kind: "tool"; readonly event: Of<"tool.called">; readonly tool: ToolFact }
  | { readonly kind: "plan"; readonly event: Of<"plan.recorded"> }
  | { readonly kind: "escalation"; readonly event: Of<"escalation.raised"> }
  | { readonly kind: "pause"; readonly event: Of<"session.paused"> }
  | { readonly kind: "epoch"; readonly event: Of<"context.epoch_started"> };

type Note = (refs: { -readonly [K in keyof ToolRefs]: ToolRefs[K] }) => void;

export interface SessionFact {
  readonly id: Ulid;
  readonly document: Slug;
  /** The first event of the session. */
  readonly first: Of<"session.started" | "session.branched">;
  started?: Of<"session.started">;
  /** The session that goes on with this one. */
  next?: Ulid;
  /** Only of a conversation with a colleague: whose generator asks, and its call that opened it. */
  readonly asker?: { readonly session: Ulid; readonly invocation: Ulid };
  ended?: Of<"session.ended">;
  /** Absent as soon as the session goes on. */
  paused?: Of<"session.paused">;
  /** Whether the agent has something in its hands: a call, or the result of one that it has not answered yet. */
  busy: boolean;
  readonly tools: Map<Ulid, ToolFact>;
  readonly items: ItemFact[];
  /** Messages of the person that no request has contained yet, by the hash of their event. */
  readonly unread: Map<Sha256, Of<"input.received">>;
  /** Effects of the last command whose call is not known: several tools run, or the one that ended had it recorded behind its end. */
  trail?: { readonly command: string; readonly notes: Note[]; ended?: ToolFact };
  /** While a tool runs, or in one command: where a candidate belongs that now gets its handle. */
  search?: { readonly trace: Ulid; readonly command: string | undefined };
}

export interface DocumentFact {
  readonly created: Of<"document.created">;
  submitted?: Of<"document.submitted">;
  bundle?: Of<"bundle.exported">;
  audit?: Ulid;
}

export interface RunFact { readonly started: Of<"exec.started">; ended?: Of<"exec.completed"> }
export interface SnapshotFact { readonly stored: Of<"snapshot.stored">; extracted?: Of<"snapshot.extracted">; fragments?: Of<"fragments.segmented"> }
export interface SearchFact { readonly event: Of<"search.performed">; readonly candidates: { readonly handle: Handle; readonly target: Extract<HandleTarget, { kind: "work" | "web" }> }[] }

export interface Facts {
  readonly sessions: Map<Ulid, SessionFact>;
  readonly documents: Map<Slug, DocumentFact>;
  readonly names: Map<string, Slug>;
  /** Time of the last event of a document, by its name. */
  readonly touched: Map<Slug, string>;
  /** Where the last event of a person belongs (READ-17). A consent or a term of the glossary belongs nowhere. */
  acted?: { readonly document: Slug; readonly session?: Ulid };
  readonly plans: Map<Ulid, Of<"plan.recorded">>;
  readonly confirmed: Map<Ulid, Of<"plan.confirmed">>;
  readonly answered: Map<Ulid, Of<"escalation.answered">>;
  readonly escalations: Map<Ulid, Of<"escalation.raised">>;
  readonly delivered: Set<Sha256>;
  readonly responses: Map<Ulid, Extract<Of<"model.responded">["data"], { outcome: "ok" }>>;
  /** Families that some answer did not show, so that only the configuration vouches for them. */
  readonly declared: Set<string>;
  readonly runs: Map<Ulid, RunFact>;
  readonly searches: Map<Ulid, SearchFact>;
  /** In the order in which they were first registered, each with its latest record. */
  readonly sources: Map<SourceId, Of<"source.registered">>;
  /** The last event that gave a work another ID. */
  readonly renamed: Map<SourceId, number>;
  readonly snapshots: Map<SourceId, SnapshotFact[]>;
  /** By the last time the file was stored. */
  readonly files: Map<Sha256, SnapshotFact>;
  readonly tables: Map<string, Of<"fragments.segmented">>;
  readonly queue: Of<"queue.item_created">[];
  /** Versions of claims that the gate has drawn for a person to read, as `<claim> <version>`. */
  readonly sampled: Set<string>;
}

export const tableKey = (snapshot: Sha256, text: Sha256): string => `${snapshot} ${text}`;

type Handlers = { [T in EventType]?: (facts: Facts, event: Of<T>) => void };

const sessionOf = ({ sessions }: Facts, { session }: LedgerEvent): SessionFact | undefined => (session === undefined ? undefined : sessions.get(session));

/**
 * Writes an effect down for the call that caused it: the one that its event names, the only one that runs in the session,
 * or the one whose end is recorded in the same command.
 */
function effect(facts: Facts, event: LedgerEvent, note: Note, invocation?: Ulid): void {
  // A person may restore a file while a tool runs.
  if (event.actor.kind === "human") return;
  const session = sessionOf(facts, event);
  if (!session) return;
  const [only, other] = session.tools.values();
  const tool = invocation === undefined ? (other === undefined ? only : undefined) : session.tools.get(invocation);
  if (tool) return note(tool.refs);
  const command = event.command?.key;
  if (command === undefined) return;
  if (session.trail?.command !== command) session.trail = { command, notes: [] };
  if (session.trail.ended) note(session.trail.ended.refs);
  else session.trail.notes.push(note);
}

function endTool(facts: Facts, event: Of<"tool.completed" | "tool.failed" | "tool.denied">): void {
  const session = sessionOf(facts, event);
  const tool = session?.tools.get(event.data.invocation);
  if (!session || !tool) return;
  tool.ended = event;
  session.tools.delete(event.data.invocation);
  const command = event.command?.key;
  if (command === undefined) return;
  if (session.trail?.command !== command) session.trail = { command, notes: [] };
  for (const note of session.trail.notes) note(tool.refs);
  session.trail.ended = tool;
}

function shown(facts: Facts, event: LedgerEvent, claim: Ulid, version: number): void {
  effect(facts, event, (refs) => { refs.claims = [...(refs.claims ?? []), { claim, version }]; });
}

const source = (facts: Facts, event: LedgerEvent, id: SourceId) => effect(facts, event, (refs) => {
  // A call that touched several works has no one source. The empty name says so until the call ends.
  if (refs.source === undefined) refs.source = id;
  else if (refs.source !== id) refs.source = "" as SourceId;
});

const add = (facts: Facts, item: ItemFact) => sessionOf(facts, item.event)?.items.push(item);

const HANDLERS: Handlers = {
  "session.branched": (facts, event) => { begin(facts, event); },
  "session.started": (facts, event) => {
    const { session: id, data: { continues } } = event;
    if (!id) return;
    const session = facts.sessions.get(id) ?? begin(facts, event);
    session.started = event;
    if (continues) {
      const before = facts.sessions.get(continues.session);
      if (before) before.next = id;
    }
  },
  "session.paused": (facts, event) => {
    const session = sessionOf(facts, event);
    if (session) [session.paused, session.busy] = [event, false];
    add(facts, { kind: "pause", event });
  },
  "session.resumed": (facts, event) => { delete sessionOf(facts, event)?.paused; },
  "session.ended": (facts, event) => {
    const session = sessionOf(facts, event);
    if (session) [session.ended, session.busy] = [event, false];
  },
  "context.epoch_started": (facts, event) => { add(facts, { kind: "epoch", event }); },

  "input.received": (facts, event) => {
    add(facts, { kind: "input", event });
    const { asked } = event.data;
    // The question stands in the conversation, and the call that asks it in the session of the writer.
    if (asked) for (const { tools } of facts.sessions.values()) { const tool = tools.get(asked); if (tool) tool.refs.session = event.session!; }
    if (event.data.origin === "user") sessionOf(facts, event)?.unread.set(event.hash, event);
  },
  "model.requested": (facts, event) => {
    const session = sessionOf(facts, event);
    for (const input of event.data.inputs ?? []) {
      facts.delivered.add(input);
      session?.unread.delete(input);
    }
    if (!session || (event.data.role !== "generator" && event.data.role !== "colleague")) return;
    session.busy = true;
  },
  "model.responded": (facts, event) => {
    if (event.data.outcome === "ok") {
      facts.responses.set(event.data.call, event.data);
      if (event.data.familyDeclared) facts.declared.add(event.data.family);
    }
    const session = sessionOf(facts, event);
    // After an answer with calls the turn goes on; after a failure RUN tries again or says why it does not.
    if (session && event.data.outcome === "ok" && event.data.stop !== "tool_use") session.busy = false;
  },
  "assistant.visible": (facts, event) => { add(facts, { kind: "message", event }); },
  "tool.called": (facts, event) => {
    const tool: ToolFact = { called: event, refs: {} };
    sessionOf(facts, event)?.tools.set(event.data.invocation, tool);
    add(facts, { kind: "tool", event, tool });
  },
  "tool.completed": endTool,
  "tool.failed": endTool,
  "tool.denied": endTool,

  "exec.started": (facts, event) => {
    facts.runs.set(event.data.run, { started: event });
    effect(facts, event, (refs) => { refs.run = event.data.run; }, event.data.invocation);
  },
  "exec.completed": ({ runs }, event) => { const run = runs.get(event.data.run); if (run) run.ended = event; },
  "workspace.written": (facts, event) => effect(facts, event, (refs) => { refs.path = event.data.path; }),

  "document.created": ({ documents }, event) => { documents.set(event.data.document, { created: event }); },
  "plan.recorded": (facts, event) => {
    facts.plans.set(event.data.plan, event);
    effect(facts, event, (refs) => { refs.plan = event.data.plan; });
    add(facts, { kind: "plan", event });
  },
  "plan.confirmed": ({ confirmed }, event) => { confirmed.set(event.data.plan, event); },
  "escalation.raised": (facts, event) => {
    facts.escalations.set(event.data.escalation, event);
    effect(facts, event, (refs) => { refs.escalation = event.data.escalation; });
    add(facts, { kind: "escalation", event });
  },
  "escalation.answered": ({ answered }, event) => { answered.set(event.data.escalation, event); },

  "claim.asserted": (facts, event) => shown(facts, event, event.data.claim, event.data.version),
  "claim.revised": (facts, event) => shown(facts, event, event.data.claim, event.data.version),

  "search.performed": (facts, event) => {
    // The first counts, as in the kernel. A person would otherwise see another search than the one that the claim rests on.
    if (!facts.searches.has(event.data.trace)) facts.searches.set(event.data.trace, { event, candidates: [] });
    effect(facts, event, (refs) => { refs.trace = event.data.trace; });
    const session = sessionOf(facts, event);
    if (session) session.search = { trace: event.data.trace, command: event.command?.key };
  },
  "handle.issued": (facts, event) => {
    const { handle, target } = event.data;
    if (target.kind === "fragment") {
      const file = facts.files.get(target.snapshot);
      if (file) source(facts, event, file.stored.data.source);
    }
    if (target.kind !== "work" && target.kind !== "web") return;
    const session = sessionOf(facts, event);
    const search = session?.search;
    // A candidate gets its handle while the tool that found it still runs, or in the command that ends it.
    if (session && search && ((search.command !== undefined && search.command === event.command?.key) || session.tools.size > 0)) facts.searches.get(search.trace)!.candidates.push({ handle, target });
  },
  "source.registered": (facts, event) => {
    const { source: id, aliases } = event.data;
    const before = facts.sources.get(id);
    if (before && aliases.some((alias) => !before.data.aliases.includes(alias))) facts.renamed.set(id, event.seq);
    facts.sources.set(id, event);
    source(facts, event, id);
  },
  "source.merged": ({ renamed }, event) => { renamed.set(event.data.into, event.seq); },
  "snapshot.stored": (facts, event) => {
    const { source: id, content } = event.data;
    const fact: SnapshotFact = { stored: event };
    facts.files.set(content.sha256, fact);
    facts.snapshots.set(id, [...(facts.snapshots.get(id) ?? []).filter(({ stored }) => stored.data.content.sha256 !== content.sha256), fact]);
    source(facts, event, id);
  },
  "snapshot.extracted": ({ files }, event) => { const file = files.get(event.data.snapshot); if (file) file.extracted = event; },
  "fragments.segmented": ({ files, tables }, event) => {
    tables.set(tableKey(event.data.snapshot, event.data.text), event);
    const file = files.get(event.data.snapshot);
    if (file) file.fragments = event;
  },

  "queue.item_created": ({ queue }, event) => { queue.push(event); },
  "audit.started": ({ documents }, event) => { const document = documents.get(event.data.document); if (document) document.audit = event.data.audit; },
  "document.submitted": ({ documents }, event) => { const document = documents.get(event.data.document); if (document) document.submitted = event; },
  "release.sampled": ({ sampled }, event) => { for (const { claim, version } of event.data.claims) sampled.add(`${claim} ${version}`); },
  "bundle.exported": ({ documents }, event) => { const document = event.data.document === undefined ? undefined : documents.get(event.data.document); if (document) document.bundle = event; },
};

function begin({ sessions, names }: Facts, event: Of<"session.started" | "session.branched">): SessionFact {
  const asked = event.type === "session.branched" ? event.data.asked : undefined;
  const asker = asked === undefined ? undefined : { session: (event as Of<"session.branched">).data.parent, invocation: asked };
  const session: SessionFact = { id: event.session!, document: event.data.document, first: event, ...(asker && { asker }), busy: false, tools: new Map(), items: [], unread: new Map() };
  sessions.set(session.id, session);
  if (event.doc) names.set(event.doc, event.data.document);
  return session;
}

/** Every event of a document counts as its last change, whatever else it means. */
const withTime = (type: EventType) => (facts: Facts, event: LedgerEvent): void => {
  (HANDLERS[type] as ((facts: Facts, event: LedgerEvent) => void) | undefined)?.(facts, event);
  const document = event.doc === null ? undefined : facts.names.get(event.doc);
  if (document !== undefined) facts.touched.set(document, event.ts);
  if (event.actor.kind !== "human") return;
  const session = event.session === undefined ? undefined : facts.sessions.get(event.session);
  const place = event.session === undefined ? document : session?.document;
  // Whoever writes to a colleague is still at work with the writer.
  if (place !== undefined) facts.acted = { document: place, ...(event.session !== undefined && { session: session?.asker?.session ?? event.session }) };
};

export const facts: Projection<Facts> = {
  init: () => ({
    sessions: new Map(), documents: new Map(), names: new Map(), touched: new Map(), plans: new Map(), confirmed: new Map(), answered: new Map(), escalations: new Map(),
    delivered: new Set(), responses: new Map(), declared: new Set(), runs: new Map(), searches: new Map(), sources: new Map(), renamed: new Map(), snapshots: new Map(), files: new Map(), tables: new Map(),
    queue: [], sampled: new Set(),
  }),
  on: Object.fromEntries(EVENT_TYPES.map((type) => [type, withTime(type)])) as Projection<Facts>["on"],
};
