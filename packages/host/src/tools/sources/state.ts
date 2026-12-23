// SPDX-License-Identifier: AGPL-3.0-only

// What the ledger says about sources, their texts and the handles that stand for them. The view of the document kernel
// answers what a claim may rest on; here is what reading needs: which ID belongs to whom, which text is still missing.

import { KERNEL_ACTOR, type Projection, jcs } from "@keraia/kernel/core";
import { DocumentView, documentState } from "@keraia/kernel/document";
import type { Actor, CheckCode, CheckReason, CheckRecord, EventData, FetchRecord, FragmentRecord, Handle, HandlePrefix, HandleTarget, NewEvent, Sha256, Slug, SourceId, Ulid, Verdict } from "@keraia/schema";
import type { State, Transaction } from "../../ports.ts";

type Stored = EventData<"snapshot.stored">;
type Extracted = EventData<"snapshot.extracted">;
export type ExtractedText = Extract<Extracted, { outcome: "ok" }>;
export type FailedExtraction = Extract<Extracted, { outcome: "failed" }>;

/** One text as it was filed under one source. The same bytes may be filed under another source as well, with fragments of their own. */
export interface Copy {
  readonly source: SourceId;
  readonly facts: Omit<Stored, "attempts">;
  /** The request that brought a page of the web, with its redirects. */
  readonly record?: FetchRecord;
  fragments?: readonly FragmentRecord[];
}

export interface KnownSource {
  facts: EventData<"source.registered">;
  readonly copies: Copy[];
}

/** The last result of a check of a source, or of one of its texts. */
export interface SourceCheck extends Pick<CheckRecord, "code" | "verdict" | "flags"> { readonly reason?: CheckReason; readonly at: string; readonly seq: number; readonly snapshot?: Sha256; /** The work has got another name since, about which nobody was asked. */ readonly partial?: true }

export interface SourcesState {
  readonly sources: Map<SourceId, KnownSource>;
  /** The source that lists this ID, for every ID and alias. Its `merged` comes on top: ask `sourceOf`. */
  readonly owners: Map<SourceId, SourceId>;
  readonly merged: Map<SourceId, SourceId>;
  /** By the hash of the content: who filed it last. That one gets the next table of fragments. */
  readonly filed: Map<Sha256, Copy>;
  readonly texts: Map<Sha256, ExtractedText>;
  readonly failures: Map<Sha256, FailedExtraction[]>;
  readonly fragments: Map<Ulid, { readonly copy: Copy; readonly record: FragmentRecord }>;
  /** In ledger order, for the index: it covers a beginning of this list. */
  readonly tables: { readonly copy: Copy; readonly fragments: readonly FragmentRecord[] }[];
  /** By what they stand for. A thing has one handle in the project. */
  readonly handles: Map<string, { readonly handle: Handle; readonly target: HandleTarget }>;
  readonly checks: Map<SourceId, SourceCheck[]>;
  /** D-ORIGIN by the hash of the file that was offered. */
  readonly origins: Map<Sha256, Verdict>;
  readonly traces: Map<Ulid, EventData<"search.performed">>;
}

const keyOf = (target: HandleTarget): string => jcs(target.kind === "web" ? { kind: "web", id: target.id } : target);

const renamed = ({ checks }: SourcesState, source: SourceId): void => {
  const found = checks.get(source);
  if (found) checks.set(source, found.map((check) => (check.code === "D-RETRACT" ? { ...check, partial: true } : check)));
};

export const sourcesState: Projection<SourcesState> = {
  init: () => ({
    sources: new Map(), owners: new Map(), merged: new Map(), filed: new Map(), texts: new Map(), failures: new Map(), fragments: new Map(), tables: [],
    handles: new Map(), checks: new Map(), origins: new Map(), traces: new Map(),
  }),
  on: {
    "source.registered": (state, { data }) => {
      const known = state.sources.get(data.source);
      if (data.aliases.some((alias) => !known?.facts.aliases.includes(alias))) renamed(state, data.source);
      if (known) known.facts = data;
      else state.sources.set(data.source, { facts: data, copies: [] });
      for (const id of [data.source, ...data.aliases]) state.owners.set(id, data.source);
    },
    "source.merged": (state, { data }) => {
      if (data.from !== data.into) state.merged.set(data.from, data.into);
      renamed(state, data.into);
    },
    "snapshot.stored": (state, { data: { attempts, ...facts } }) => {
      const copies = state.sources.get(facts.source)?.copies;
      const known = copies?.find((copy) => copy.facts.content.sha256 === facts.content.sha256);
      const record = facts.origin === "web" ? attempts.at(-1)?.fetch : undefined;
      const copy = known ?? { source: facts.source, facts, ...(record && { record }) };
      if (!known) copies?.push(copy);
      state.filed.set(facts.content.sha256, copy);
    },
    "snapshot.extracted": (state, { data }) => {
      if (data.outcome === "ok") state.texts.set(data.snapshot, data);
      else state.failures.set(data.snapshot, [...state.failures.get(data.snapshot) ?? [], data]);
    },
    "fragments.segmented": (state, { data }) => {
      const copy = state.filed.get(data.snapshot);
      if (!copy) return;
      copy.fragments = data.fragments;
      state.tables.push({ copy, fragments: data.fragments });
      for (const record of data.fragments) state.fragments.set(record.id, { copy, record });
    },
    "handle.issued": (state, { data: { handle, target } }) => { if (!state.handles.has(keyOf(target))) state.handles.set(keyOf(target), { handle, target }); },
    "check.recorded": (state, { ts, seq, data }) => {
      if ("file" in data.target) state.origins.set(data.target.file, data.verdict);
      if (!("source" in data.target)) return;
      const { source, snapshot } = data.target;
      const check: SourceCheck = { code: data.code, verdict: data.verdict, flags: data.flags, at: ts, seq, ...("reason" in data && { reason: data.reason }), ...(snapshot !== undefined && { snapshot }) };
      const others = (state.checks.get(source) ?? []).filter((one) => one.code !== check.code || one.snapshot !== check.snapshot);
      state.checks.set(source, [...others, check]);
    },
    "search.performed": (state, { data }) => { state.traces.set(data.trace, data); },
  },
};

/** The living source with this ID or alias, and whether the way there leads over a merge. */
export function sourceOf(state: Readonly<SourcesState>, id: SourceId): { id: SourceId; source: KnownSource; merged: boolean } | undefined {
  let at = state.owners.get(id);
  if (at === undefined) return undefined;
  const seen = new Set<SourceId>();
  for (let next = state.merged.get(at); next !== undefined && !seen.has(next); next = state.merged.get(next)) {
    seen.add(next);
    at = next;
  }
  const source = state.sources.get(at);
  return source && { id: at, source, merged: seen.size > 0 };
}

/** Everything a source was ever called: its IDs and those of the sources that were merged into it. */
export function familyOf(state: Readonly<SourcesState>, id: SourceId): SourceId[] {
  return [...state.sources.keys()].filter((one) => sourceOf(state, one)?.id === id);
}

/** The copies of a source and of everything merged into it, in the order in which they were stored. */
export const copiesOf = (state: Readonly<SourcesState>, id: SourceId): Copy[] => familyOf(state, id).flatMap((one) => state.sources.get(one)!.copies);

export const checkOf = (state: Readonly<SourcesState>, source: SourceId, code: CheckCode): SourceCheck | undefined => state.checks.get(source)?.findLast((check) => check.code === code);

/** The last word on one text, whether it was said before or after its source was merged into another one. */
export function textCheck(state: Readonly<SourcesState>, { source, facts }: Copy, code: "D-SNAPSHOT-ID" | "D-WEB-ID"): SourceCheck | undefined {
  const [then, now] = [source, sourceOf(state, source)?.id ?? source].map((id) => state.checks.get(id)?.findLast((check) => check.code === code && check.snapshot === facts.content.sha256));
  return then && now ? (now.seq > then.seq ? now : then) : now ?? then;
}

export interface ReadableCopy extends Copy { fragments: readonly FragmentRecord[] }
/** A text that may be shown: it was cut into fragments and nobody found out that it is another work. */
export const isReadable = (state: Readonly<SourcesState>, copy: Copy): copy is ReadableCopy =>
  copy.fragments !== undefined && copy.fragments.length > 0 && textCheck(state, copy, "D-SNAPSHOT-ID")?.verdict !== "fail";

const PREFIX: Record<HandleTarget["kind"], HandlePrefix> = { work: "s", web: "s", fragment: "e", search: "q", claim: "c" };

/** What one session sees of the handles: those of its own history and those that belong to every history. */
export const viewOf = (state: State, session: Ulid): DocumentView => new DocumentView(state.of(documentState), session, () => undefined);

/** Whether a history has the handle of this target already. `undefined`: that of every session. */
function isShown(state: State, session: Ulid | undefined, target: HandleTarget): boolean {
  const known = state.of(sourcesState).handles.get(keyOf(target));
  if (!known) return false;
  return session === undefined ? state.of(documentState).handles.get(known.handle)!.issued.some((issue) => issue.session === undefined) : viewOf(state, session).resolve(known.handle, Infinity)!.read;
}
export const areShown = (state: State, session: Ulid | undefined, targets: readonly HandleTarget[]): boolean => targets.every((target) => isShown(state, session, target));

/** The handles by which the project knows these targets, as far as it does. */
export const handlesOf = (state: State, targets: readonly HandleTarget[]): (Handle | undefined)[] => targets.map((target) => state.of(sourcesState).handles.get(keyOf(target))?.handle);

/**
 * Handles for a session, one for each target. A handle is issued again where the history of this session does not have
 * it, because a claim may only name what its own history shows. Nothing is recorded for the others. Without a session
 * they belong to every history of the document's sessions.
 */
export function issueHandles(tx: Transaction, session: Ulid | undefined, targets: readonly HandleTarget[], { actor = KERNEL_ACTOR, document }: { actor?: Actor; document?: Slug } = {}): Handle[] {
  const { handles } = tx.of(sourcesState);
  const issued = new Map<string, Handle>();
  return targets.map((wanted) => {
    const key = keyOf(wanted);
    const mine = issued.get(key);
    if (mine) return mine;
    // The first target stands: a page may be found by a search and be linked from another page.
    const { handle, target } = handles.get(key) ?? { handle: tx.kernel.handles.next(PREFIX[wanted.kind]), target: wanted };
    issued.set(key, handle);
    if (!isShown(tx, session, wanted)) tx.append({ type: "handle.issued", actor, ...(session !== undefined && { session }), data: { handle, target, ...(session === undefined && document !== undefined && { document }) } });
    return handle;
  });
}

/** An event about sources belongs to the project and to no document. */
export const ofProject = <T extends NewEvent>(event: T): T => ({ ...event, doc: null });
