// SPDX-License-Identifier: AGPL-3.0-only

// What goes from one agent to another besides words, in both directions. A text names handles; what stands behind them
// comes from the ledger and never from the text. So a message can point at a passage, but it cannot make one.

import type { DocumentView } from "@keraia/kernel/document";
import type { FragmentRecord, Handle, HandleTarget, SourceId, Ulid } from "@keraia/schema";
import { type KnownClaim, isTakenOut, knownClaims } from "../loop/knowledge.ts";
import type { Blobs, State, Transaction } from "../ports.ts";
import { DATA_NOTE, barred, named, passage, quoted } from "../tools/sources/present.ts";
import { recordedCsl } from "../tools/sources/register.ts";
import { recordOf } from "../tools/sources/reading.ts";
import { handlesOf, isReadable, issueHandles, sourceOf, sourcesState } from "../tools/sources/state.ts";
import { LISTED, PASSAGES, PASSAGE_CHARS } from "./limits.ts";

type Target<K extends HandleTarget["kind"]> = Extract<HandleTarget, { kind: K }>;
interface ChosenPassage { readonly target: Target<"fragment">; readonly record: FragmentRecord; readonly text: string; readonly source: SourceId; readonly copy: SourceId }
interface ChosenWork { readonly target: Target<"work" | "web">; readonly title: string }

/** What is ready to cross. Nothing of it is issued yet. */
export interface Choice {
  readonly passages: readonly ChosenPassage[];
  readonly works: readonly ChosenWork[];
  readonly claims: readonly Pick<KnownClaim, "handle" | "kind" | "line">[];
  /** Named by the sender, and never given to it. */
  readonly foreign: readonly Handle[];
  /** Searches: whoever says that nothing was found has to have searched. */
  readonly searches: readonly Handle[];
  /** What could not come along: there was no room, the text is not there or belongs to another work, or the claim is gone. */
  readonly left: readonly Handle[];
  /** Every source whose words are in it, or in the lines of the claims. */
  readonly sources: readonly SourceId[];
}

const HANDLE = /(?<![\p{L}\p{N}_:])[esqc]:[0-9a-z]{5}(?![\p{L}\p{N}_])/giu;
/** Whatever looks like a handle, in the order of the text, each once. */
export const handlesIn = (text: string): Handle[] => [...new Set((text.match(HANDLE) ?? []).map((found) => found.toLowerCase() as Handle))];

export interface Wanted {
  /** Of the sender: which handles it was given. */
  readonly view: DocumentView;
  /** Of the document: claims belong to the writer, whoever names them. */
  readonly document: DocumentView;
  /** Named by the sender. The first go first when there is little room. */
  readonly handles: readonly Handle[];
  /**
   * What the sender has really been shown. A conversation descends from the session that asks, so by its history alone it
   * would have everything that the writer has. Without this the history decides.
   */
  readonly given?: ReadonlySet<Handle>;
  /** Claims that go along with everything they rest on, as the ledger has it and not as the sender tells it. */
  readonly claims?: readonly Handle[];
}

/** Chooses what a text may bring along. The texts are read afterwards, because the state is valid only until this returns. */
export function choose(state: State, { view, document, handles, given, claims = [] }: Wanted): (blobs: Pick<Blobs, "read">) => Promise<Choice> {
  const sources = state.of(sourcesState);
  const known = new Map(knownClaims(document, false).map((claim) => [claim.handle, claim]));
  const fragments = new Map<Ulid, Target<"fragment">>();
  const works = new Map<Handle, Target<"work" | "web">>();
  const lines = new Map<Handle, KnownClaim>();
  const [foreign, searches, gone, used] = [new Set<Handle>(), new Set<Handle>(), new Set<Handle>(), new Set<SourceId>()];

  const evidence = (claim: KnownClaim) => document.claims.get(claim.id)!.current.content.evidence.flatMap(({ fragment }) => sources.fragments.get(fragment) ?? []);
  const add = (claim: KnownClaim, isWhole: boolean) => {
    if (lines.has(claim.handle)) return;
    lines.set(claim.handle, claim);
    // Its line holds words of what it cites, also where the passages stay behind.
    for (const { copy, record } of evidence(claim)) {
      used.add(copy.source);
      if (isWhole) fragments.set(record.id, { kind: "fragment", fragment: record.id, snapshot: copy.facts.content.sha256 });
    }
    if (!isWhole) return;
    for (const id of document.claims.get(claim.id)!.current.content.premises ?? []) {
      const premise = document.claims.get(id);
      const found = premise?.handle && !isTakenOut(document, premise) ? known.get(premise.handle) : undefined;
      if (found) add(found, true);
    }
  };
  for (const handle of claims) add(known.get(handle)!, true);
  for (const handle of handles) {
    const found = view.resolve(handle, Number.POSITIVE_INFINITY);
    if (!found?.read || given?.has(handle) === false) foreign.add(handle);
    else if (found.target.kind === "fragment") fragments.set(found.target.fragment, found.target);
    else if (found.target.kind === "search") searches.add(handle);
    else if (found.target.kind === "claim") { const claim = known.get(handle); if (claim) add(claim, false); else gone.add(handle); }
    else works.set(handle, found.target);
  }

  const passages = [...fragments.values()].map((target) => {
    const { copy, record } = sources.fragments.get(target.fragment) ?? {};
    const text = copy && isReadable(sources, copy) ? sources.texts.get(target.snapshot)?.text : undefined;
    return { target, handle: handlesOf(state, [target])[0]!, ...(copy && record && text && { found: { record, text, copy: copy.source, source: sourceOf(sources, copy.source)?.id ?? copy.source } }) };
  });
  const titles = [...works.values()].map((target) => ({ target, csl: sourceOf(sources, target.id)?.source.facts.csl }));
  const traces = [...sources.traces.values()].reverse();

  return async (blobs) => {
    const texts = new Map<string, readonly string[]>();
    const chars = async (ref: Parameters<Blobs["read"]>[0]) => {
      if (!texts.has(ref.sha256)) texts.set(ref.sha256, [...new TextDecoder().decode(await blobs.read(ref))]);
      return texts.get(ref.sha256)!;
    };
    const [chosen, left]: [ChosenPassage[], Handle[]] = [[], [...gone]];
    let size = 0;
    for (const { target, handle, found } of passages) {
      const text = found && (await chars(found.text)).slice(found.record.start, found.record.end).join("");
      // One passage always goes, however long it is. The kernel does not cut one.
      if (text === undefined || chosen.length === PASSAGES || (chosen.length > 0 && size + text.length > PASSAGE_CHARS)) { left.push(handle); continue; }
      size += text.length;
      chosen.push({ target, record: found!.record, text, source: found!.source, copy: found!.copy });
    }
    const titled: ChosenWork[] = [];
    for (const { target, csl } of titles.slice(0, LISTED)) {
      const title = csl ? recordOf(target.id, await blobs.read(csl)).title : (await recordedCsl(blobs, traces, target.id))?.title;
      titled.push({ target, title: title ?? target.id });
    }
    return {
      passages: chosen, works: titled, claims: [...lines.values()].map(({ handle, kind, line }) => ({ handle, kind, line })), foreign: [...foreign], searches: [...searches], left: [...left, ...[...works.keys()].slice(LISTED)],
      sources: [...new Set([...used, ...chosen.flatMap(({ copy, source }) => [copy, source])])],
    };
  };
}

/** Never more than a reader can use, and never silent about the rest. */
const listed = (handles: readonly Handle[]): string => `${handles.slice(0, LISTED).join(", ")}${handles.length > LISTED ? ` and ${handles.length - LISTED} more` : ""}`;

/** Something that crosses, as its receiver sees it: the lines, and what was issued for them. */
export interface Crossing { readonly lines: readonly string[]; readonly passages: readonly Handle[]; readonly works: readonly Handle[] }

/** Issues what was chosen in the session of the receiver, and says what it is. `sender` as in "never given to the colleague". */
export function cross(tx: Transaction, session: Ulid, choice: Choice, sender: string): Crossing {
  const { sources } = tx.of(sourcesState);
  const targetOf = (id: SourceId): HandleTarget => (sources.get(id)?.facts.via === "web" ? { kind: "web", id, url: id.slice(4), via: "page_link" } : { kind: "work", id });
  const origins = issueHandles(tx, session, choice.passages.map(({ source }) => targetOf(source)));
  const passages = issueHandles(tx, session, choice.passages.map(({ target }) => target));
  const works = issueHandles(tx, session, choice.works.map(({ target }) => target));
  const { claims, foreign, searches, left } = choice;
  const lines = [
    ...claims.flatMap(({ handle, kind, line }) => [`${handle} · a claim of the document, ${kind}`, barred(line)]),
    ...(passages.length > 0 ? ["Passages, cut from the stored texts by the kernel:", DATA_NOTE, "", ...choice.passages.map(({ record, text, source }, i) => passage({ handle: passages[i]!, record, text, source: { handle: origins[i]!, id: source } }))] : []),
    ...(works.length > 0 ? ["Works. Only their titles are shown here, and a title supports nothing:", ...choice.works.map(({ target, title }, i) => `${works[i]!} ${quoted(title)} · ${named(target.id)}`)] : []),
    ...(left.length > 0 ? [`Not shown, because there is no room for it, its text is not there or it is no longer in the document: ${listed(left)}`] : []),
    ...(searches.length > 0 ? [`Searches of its own (${listed(searches)}) stay there. Whoever claims that nothing was found has to have searched.`] : []),
    ...(foreign.length > 0 ? [`Named in the words above, and never given to ${sender}: ${listed(foreign)}. Nothing stands behind them here.`] : []),
  ];
  return { lines, passages: [...new Set(passages)], works: [...new Set([...origins, ...works])] };
}
