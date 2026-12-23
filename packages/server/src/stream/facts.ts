// SPDX-License-Identifier: AGPL-3.0-only

// What the view of an event needs from other events. Everything here is settled before the event that asks for it, so a
// view says the same live and in a replay years later.

import type { Projection } from "@keraia/kernel/core";
import type { LedgerEvent, Sha256, Slug, SourceId, Ulid } from "@keraia/schema";
import type { ToolRefs } from "../contract/index.ts";

interface Trail extends Omit<ToolRefs, "source" | "claims"> {
  sources: Set<SourceId>;
  claims: NonNullable<ToolRefs["claims"]>[number][];
}

export interface FeedFacts {
  /** Where a claim stands. Later events name only its ID. */
  readonly places: Map<Ulid, { document: Slug; section: Slug }>;
  /** Hash of an `input.received` to its ID. */
  readonly inputs: Map<Sha256, Ulid>;
  /** Attempts of the generator, and of a colleague in its conversation, that have not ended, as `<call>:<attempt>`, with their session. Only these have live text. */
  readonly open: Map<string, Ulid>;
  /** Calls that ended at the length limit. */
  readonly cut: Set<Ulid>;
  /** What a call of a tool has produced. */
  readonly refs: Map<Ulid, ToolRefs>;
  readonly running: Map<Ulid, Trail>;
  /** By session: its calls of tools that have not ended. */
  readonly calls: Map<Ulid, Set<Ulid>>;
  readonly snapshots: Map<Sha256, SourceId>;
  /** The effects of the last command, for a tool that records them together with its end. */
  last: { key: string | undefined; trail: Trail };
}

export const attemptKey = ({ call, attempt }: { call: Ulid; attempt: number }): string => `${call}:${attempt}`;

const newTrail = (): Trail => ({ sources: new Set(), claims: [] });

/** Writes an effect down for the call that caused it: the only open one of the session, or the one that ends with this command. */
function effect(state: FeedFacts, { session, command, actor }: LedgerEvent, note: (trail: Trail) => void, invocation?: Ulid): void {
  // A person may restore a file while a tool runs.
  if (actor.kind === "human") return;
  if (!command || state.last.key !== command.key) state.last = { key: command?.key, trail: newTrail() };
  note(state.last.trail);
  const calls = session && state.calls.get(session);
  const [only, other] = calls ?? [];
  const running = state.running.get(invocation ?? (other === undefined ? only : undefined) ?? "");
  if (running) note(running);
}

function end(state: FeedFacts, { session, command, data: { invocation } }: LedgerEvent<"tool.completed" | "tool.failed" | "tool.denied">): void {
  const seen = state.running.get(invocation);
  const together = command && state.last.key === command.key ? state.last.trail : undefined;
  const { sources, claims, ...one } = { ...together, ...seen, sources: new Set([...(seen?.sources ?? []), ...(together?.sources ?? [])]), claims: seen?.claims.length ? seen.claims : (together?.claims ?? []) };
  const [source, another] = sources;
  // A call that touched several works, such as `find`, has no one source.
  const refs: ToolRefs = { ...one, ...(source !== undefined && another === undefined && { source }), ...(claims.length > 0 && { claims }) };
  if (Object.keys(refs).length > 0) state.refs.set(invocation, refs);
  state.running.delete(invocation);
  if (session) state.calls.get(session)?.delete(invocation);
}

export const feedFacts: Projection<FeedFacts> = {
  init: () => ({ places: new Map(), inputs: new Map(), open: new Map(), cut: new Set(), refs: new Map(), running: new Map(), calls: new Map(), snapshots: new Map(), last: { key: undefined, trail: newTrail() } }),
  on: {
    "input.received": (state, { hash, id, session, data: { asked } }) => {
      state.inputs.set(hash, id);
      // The question stands in the conversation, and the call that asks it in the session of the writer.
      const asking = asked && state.running.get(asked);
      if (session && asking) asking.session = session;
    },
    "model.requested": (state, { session, data }) => { if (session && (data.role === "generator" || data.role === "colleague")) state.open.set(attemptKey(data), session); },
    "model.responded": (state, { data }) => {
      state.open.delete(attemptKey(data));
      if (data.outcome === "ok" && data.stop === "length") state.cut.add(data.call);
    },
    "claim.asserted": (state, event) => {
      const { claim, version, document, section } = event.data;
      state.places.set(claim, { document, section });
      effect(state, event, ({ claims }) => claims.push({ claim, version }));
    },
    "claim.revised": (state, event) => {
      const { claim, version } = event.data;
      effect(state, event, ({ claims }) => claims.push({ claim, version }));
    },
    "tool.called": (state, { session, data: { invocation } }) => {
      state.running.set(invocation, newTrail());
      if (session) state.calls.set(session, (state.calls.get(session) ?? new Set()).add(invocation));
    },
    "tool.completed": end,
    "tool.failed": end,
    "tool.denied": end,
    "search.performed": (state, event) => effect(state, event, (trail) => { trail.trace = event.data.trace; }),
    "plan.recorded": (state, event) => effect(state, event, (trail) => { trail.plan = event.data.plan; }),
    "escalation.raised": (state, event) => effect(state, event, (trail) => { trail.escalation = event.data.escalation; }),
    "workspace.written": (state, event) => effect(state, event, (trail) => { trail.path = event.data.path; }),
    "exec.started": (state, event) => effect(state, event, (trail) => { trail.run = event.data.run; }, event.data.invocation),
    "source.registered": (state, event) => effect(state, event, ({ sources }) => sources.add(event.data.source)),
    "snapshot.stored": (state, event) => {
      state.snapshots.set(event.data.content.sha256, event.data.source);
      effect(state, event, ({ sources }) => sources.add(event.data.source));
    },
    "handle.issued": (state, event) => {
      const { target } = event.data;
      const source = target.kind === "fragment" ? state.snapshots.get(target.snapshot) : undefined;
      if (source !== undefined) effect(state, event, ({ sources }) => sources.add(source));
    },
  },
};
