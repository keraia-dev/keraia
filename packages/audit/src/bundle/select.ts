// SPDX-License-Identifier: AGPL-3.0-only

// Which events a bundle of a document shows in full (docs/bundle-format.md, 6.1). All others become stubs that say of
// which type and document they are. What another document found out about a source of this one is never hidden: no
// verifier could notice, because a stub does not say what it is about (BUNDLE-04).

import type { DocumentId, LedgerEvent } from "@keraia/schema";
import { jcs } from "@keraia/kernel/core";
import { DocumentView } from "@keraia/kernel/document";
import { BundleError } from "./error.ts";
import { type Thing, definitionsOf, isShared, keyOf, referencesOf, subjectsOf, textsIn, versionOf } from "./refs.ts";

const ALWAYS: ReadonlySet<LedgerEvent["type"]> = new Set(["glossary.updated", "ledger.recovered", "ledger.lock_recovered"]);
const OF_DOCUMENT: ReadonlySet<LedgerEvent["type"]> = new Set(["document.created", "document.branch_selected"]);

const listed = <V>(map: Map<string, V[]>, key: string, value: V) => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]); };

/** Positions of the full events. `history` is that of the branch the bundle shows; the conversations it asked for are shown as a whole. */
export function visibleEvents(events: readonly LedgerEvent[], doc: DocumentId, history: DocumentView): ReadonlySet<number> {
  const definers = new Map<string, LedgerEvent[]>();
  /** Shared facts by the sources and snapshots they are about. */
  const facts = new Map<string, LedgerEvent[]>();
  /** Results of auditors and of the support check by the version of the claim, and where each audit ends. */
  const judged = new Map<string, LedgerEvent<"check.recorded">[]>();
  const ends = new Map<string, number>();
  const starts = events.filter(({ type }) => type === "session.started" || type === "session.branched");
  for (const event of events) {
    if (event.type === "check.recorded" && event.data.code.startsWith("M-SUPPORT-")) listed(judged, jcs(event.data.target), event);
    if (event.type === "audit.completed") ends.set(event.data.audit, event.seq);
    for (const thing of definitionsOf(event)) listed(definers, keyOf(thing), event);
    if (isShared(event)) for (const subject of subjectsOf(event)) listed(facts, subject, event);
  }
  const visible = new Set<number>();
  /** The one the event means: of two branches both can have a version 2 of a claim. */
  const definerOf = (thing: Thing, seq: number): LedgerEvent | undefined => {
    const before = (definers.get(keyOf(thing)) ?? []).filter((event) => event.seq < seq);
    return before.findLast((event) => visible.has(event.seq)) ?? before.at(-1);
  };

  /** Whether the history had all claims of an audit when it began. If not, it was one of another branch (A.9). */
  const isOwn = ({ seq, data }: LedgerEvent<"audit.started">): boolean =>
    data.claims.every(({ claim, version }) => (definers.get(keyOf(versionOf(claim, version))) ?? []).some((definer) => definer.seq < seq && history.has(definer)));

  /**
   * What the numbers of an audit are counted from (8.1): its verdicts, the sessions they stand in, and what the support
   * check has said there. This history may have left such a session while the audit ran, or never have been in it.
   */
  const countedIn = ({ seq, data }: LedgerEvent<"audit.started">): LedgerEvent[] => data.claims.flatMap((claim) => {
    const results = judged.get(jcs(claim)) ?? [];
    return results.filter((verdict) => verdict.data.code === "M-SUPPORT-AUDIT" && verdict.seq > seq && verdict.seq < (ends.get(data.audit) ?? Infinity)).flatMap((verdict) => {
      if (verdict.session === undefined) return [verdict];
      const there = new DocumentView(history.state, verdict.session, () => undefined);
      return [verdict, ...[...starts, ...results.filter((result) => result.data.code === "M-SUPPORT-CHECK")].filter((event) => there.has(event))];
    });
  });

  const isHidden = (event: LedgerEvent): boolean => {
    const things = referencesOf(event);
    const audit = event.type === "audit.started" ? event : things.filter(({ kind }) => kind === "audit").map((thing) => definerOf(thing, event.seq))[0];
    if (audit?.type === "audit.started") return !isOwn(audit);
    const claims = things.filter(({ kind }) => kind === "claim" || kind === "revision");
    return claims.length > 0 && claims.every((thing) => (definers.get(keyOf(thing)) ?? []).every((definer) => !visible.has(definer.seq)));
  };

  const open: LedgerEvent[] = [];
  const show = (event: LedgerEvent) => { if (!visible.has(event.seq)) { visible.add(event.seq); open.push(event); } };
  for (const event of events) {
    if (event.seq === 0 || ALWAYS.has(event.type) || (event.session !== undefined && history.covers(event)) || (event.doc === doc && OF_DOCUMENT.has(event.type))) show(event);
  }
  for (const event of events) if (event.doc === doc && event.session === undefined && !isHidden(event)) show(event);

  const known = new Set<string>();
  for (const event of open) {
    if (event.type === "audit.started") countedIn(event).forEach(show);
    for (const thing of referencesOf(event)) { const definer = definerOf(thing, event.seq); if (definer) show(definer); }
    for (const text of textsIn(event.data)) {
      if (known.has(text)) continue;
      known.add(text);
      for (const fact of facts.get(text) ?? []) show(fact);
    }
  }
  refuseHiddenFacts(events, visible, facts);
  return visible;
}

/** Another way to the same question, so that a mistake above ends the export and not in somebody's trust. */
function refuseHiddenFacts(events: readonly LedgerEvent[], visible: ReadonlySet<number>, facts: ReadonlyMap<string, readonly LedgerEvent[]>): void {
  const shown = new Set(events.filter(({ seq }) => visible.has(seq)).flatMap((event) => [...textsIn(event.data)]).filter((text) => facts.has(text)));
  const lost = events.filter((event) => !visible.has(event.seq) && isShared(event)).flatMap(subjectsOf).filter((subject) => shown.has(subject));
  if (lost.length > 0) throw new BundleError("source_would_be_hidden", "events about sources of this document would be hidden", [...new Set(lost)]);
}

/** How many events a chain has that ends with the command of an event. */
export const endOfCommand = ({ seq, command }: LedgerEvent): number => (command ? seq - command.index + command.count : seq + 1);
