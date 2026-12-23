// SPDX-License-Identifier: AGPL-3.0-only

// What events say about each other (docs/bundle-format.md, 6.2): what an event defines, and what it refers to. The
// exporter closes the visible events over these references, and the verifier looks for each of them.

import type { BlobRef, EventType, LedgerEvent, RedactedEvent } from "@keraia/schema";

export type ChainItem = LedgerEvent | RedactedEvent;
export const isFull = (item: ChainItem): item is LedgerEvent => !("redacted" in item);
export const fullEvents = (items: readonly ChainItem[]): LedgerEvent[] => items.filter(isFull);

/** Kinds of things that events refer to, with the types of the events that can define them. */
const DEFINED_BY = {
  config: ["config.recorded"], policy: ["policy.recorded"], session: ["session.started", "session.branched"], plan: ["plan.recorded"],
  claim: ["claim.asserted"], revision: ["claim.revised"], fragment: ["fragments.segmented"], trace: ["search.performed"], snapshot: ["snapshot.stored"], source: ["source.registered"],
  version: ["claim.asserted", "claim.revised"], decision: ["human.decided"], input: ["input.received"], check: ["check.recorded"], call: ["model.requested"],
  audit: ["audit.started"], release: ["release.started"], escalation: ["escalation.raised"], bibliography: ["bibliography.recorded"],
} as const satisfies Record<string, readonly EventType[]>;
export type ThingKind = keyof typeof DEFINED_BY;
export const definersOf = (kind: ThingKind): readonly EventType[] => DEFINED_BY[kind];

export interface Thing { readonly kind: ThingKind; readonly id: string }
export const keyOf = ({ kind, id }: Thing): string => `${kind} ${id}`;

/** A version of a claim. Only version 1 is asserted. */
export const versionOf = (claim: string, version: number): Thing => (version === 1 ? { kind: "claim", id: claim } : { kind: "revision", id: `${claim} ${version}` });

/** Rule 6 of 6.1: facts about sources belong to every document that has the source, whoever recorded them. */
export function isShared({ type, data }: LedgerEvent): boolean {
  switch (type) {
    case "source.registered": case "source.merged": case "snapshot.stored": case "snapshot.extracted": case "fragments.segmented": case "bibkey.assigned": return true;
    case "check.recorded": return "source" in data.target || "snapshot" in data.target || "file" in data.target;
    default: return false;
  }
}

/** Sources and snapshots that a shared fact is about. */
export function subjectsOf({ type, data }: LedgerEvent): string[] {
  switch (type) {
    case "source.registered": return [data.source, ...data.aliases];
    case "source.merged": return [data.from, data.into];
    case "snapshot.stored": return [data.content.sha256, data.source];
    case "snapshot.extracted": case "fragments.segmented": return [data.snapshot];
    case "bibkey.assigned": return [data.source];
    case "check.recorded": return [data.target].flatMap((target) => ("source" in target ? [target.source, ...(target.snapshot ? [target.snapshot] : [])] : "snapshot" in target ? [target.snapshot] : "file" in target ? [target.file] : []));
    default: return [];
  }
}

export function definitionsOf({ type, hash, session, data }: LedgerEvent): Thing[] {
  const one = (kind: ThingKind, id: string | undefined): Thing[] => (id === undefined ? [] : [{ kind, id }]);
  switch (type) {
    case "config.recorded": return one("config", data.hash);
    case "policy.recorded": return one("policy", data.hash);
    case "session.started": case "session.branched": return one("session", session);
    case "plan.recorded": return one("plan", data.plan);
    case "claim.asserted": case "claim.revised": return [versionOf(data.claim, data.version), { kind: "version", id: hash }];
    case "fragments.segmented": return data.fragments.flatMap(({ id }) => one("fragment", id));
    case "search.performed": return one("trace", data.trace);
    case "snapshot.stored": return one("snapshot", data.content.sha256);
    case "source.registered": return [data.source, ...data.aliases].flatMap((id) => one("source", id));
    case "human.decided": return one("decision", hash);
    case "input.received": return one("input", hash);
    case "check.recorded": return one("check", data.check);
    case "model.requested": return one("call", data.call);
    case "audit.started": return one("audit", data.audit);
    case "release.started": return one("release", data.release);
    case "escalation.raised": return one("escalation", data.escalation);
    case "bibliography.recorded": return one("bibliography", data.bibliography);
    default: return [];
  }
}

export function referencesOf(event: LedgerEvent): Thing[] {
  const { type, session, data } = event;
  const things = new Map<string, Thing>();
  const add = (kind: ThingKind, ...ids: (string | undefined)[]) => { for (const id of ids) if (id !== undefined) things.set(`${kind} ${id}`, { kind, id }); };
  if (type !== "session.started" && type !== "session.branched" && !isShared(event)) add("session", session);
  // Claim versions stand in many places, and always in the same form.
  const claims = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    const { claim, version } = value as { claim?: unknown; version?: unknown };
    if (typeof claim === "string" && typeof version === "number") { const thing = versionOf(claim, version); things.set(keyOf(thing), thing); }
    for (const item of Object.values(value)) claims(item);
  };
  if (type !== "claim.asserted" && type !== "claim.revised") claims(data);
  switch (type) {
    case "session.started": add("config", data.config); add("policy", data.policy); add("session", data.continues?.session); break;
    case "session.branched": add("session", data.parent); break;
    case "session.paused": add("escalation", data.escalation); break;
    case "document.created": case "plan.confirmed": add("plan", data.plan); break;
    case "document.branch_selected": case "document.submitted": add("session", data.branch); break;
    case "document.built": add("session", data.branch); add("policy", data.policy); break;
    case "model.requested": add("input", ...(data.inputs ?? [])); break;
    case "model.responded": case "assistant.visible": case "tool.called": add("call", data.call); break;
    case "source.merged": add("source", data.from, data.into); break;
    case "snapshot.stored": add("source", data.source); break;
    case "snapshot.extracted": case "fragments.segmented": add("snapshot", data.snapshot); break;
    case "bibkey.assigned": add("source", data.source); break;
    case "handle.issued":
      if (data.target.kind === "fragment") { add("fragment", data.target.fragment); add("snapshot", data.target.snapshot); }
      if (data.target.kind === "search") add("trace", data.target.trace);
      if (data.target.kind === "claim") add("claim", data.target.claim);
      break;
    case "claim.asserted": case "claim.revised":
      add("fragment", ...data.evidence.map(({ fragment }) => fragment));
      add("trace", ...(data.traces ?? []));
      add("claim", ...(data.premises ?? []), ...(type === "claim.asserted" ? [data.supersedes] : []));
      break;
    case "claim.escalated": case "escalation.answered": add("escalation", data.escalation); break;
    case "check.recorded":
      add("call", data.method?.call);
      if ("source" in data.target) add("source", data.target.source);
      if ("snapshot" in data.target) add("snapshot", data.target.snapshot);
      if ("bibliography" in data.target) add("bibliography", data.target.bibliography);
      break;
    case "probe.recorded": add("audit", data.audit); add("fragment", ...data.fragments); add("call", data.call); break;
    case "audit.completed": add("audit", data.audit); break;
    case "release.gated": case "release.sampled": case "bundle.exported": add("release", data.release); break;
    case "release.signed": {
      const { signed, signedAgainstAuditor, retracted, overrides, acknowledged, signedPlan } = data.statement;
      add("release", data.release);
      add("decision", ...[...signed, ...signedAgainstAuditor, ...retracted, ...acknowledged].map(({ decision }) => decision), ...overrides, signedPlan);
      add("check", ...signedAgainstAuditor.map(({ against }) => against));
      break;
    }
    case "human.decided":
      add("decision", data.replaces);
      if ("on" in data) add("version", data.on);
      if ("against" in data) add("check", data.against);
      if (data.decision === "sign_plan") add("plan", data.plan);
      if (data.decision === "acknowledge") add("release", data.release);
      break;
  }
  return [...things.values()];
}

/** Every BlobRef of an event, in the order of its keys in JCS. */
export function* blobRefs(value: unknown): Generator<BlobRef> {
  if (typeof value !== "object" || value === null) return;
  const { sha256, class: kind } = value as { sha256?: unknown; class?: unknown };
  if (typeof sha256 === "string" && typeof kind === "string") yield value as BlobRef;
  else if (Array.isArray(value)) for (const item of value) yield* blobRefs(item);
  else for (const key of Object.keys(value).sort()) yield* blobRefs((value as Record<string, unknown>)[key]);
}

/** Every text in a payload that could name something. */
export function* textsIn(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (typeof value === "object" && value !== null) for (const item of Object.values(value)) yield* textsIn(item);
}
