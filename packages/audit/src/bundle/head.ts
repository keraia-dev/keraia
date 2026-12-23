// SPDX-License-Identifier: AGPL-3.0-only

import { type AlgorithmId, BUNDLE_FORMATS, type BundleHead, type BundleProfile, GUARANTEES, GUARANTEES_VERSION, type Included, type LedgerEvent, type Slug, type Ulid } from "@keraia/schema";
import { foldEvents, hashJson } from "@keraia/kernel/core";
import { DocumentView, documentState } from "@keraia/kernel/document";
import { REPORT_VERSION } from "../report/index.ts";
import { type ChainItem, fullEvents } from "./refs.ts";

/** The choices that no event tells. */
export interface HeadChoice { readonly profile: BundleProfile; readonly release?: Ulid; readonly branch?: Ulid; readonly included?: Included }

export const NOTHING_PRIVATE: Included = { chat: false, modelTraffic: false, work: false };

/** Which events belong to the history of a session (annex A.2). `null` if the session never began. */
export function historyOf(events: readonly LedgerEvent[], session: Ulid): DocumentView | null {
  const state = foldEvents(events.filter(({ type }) => type === "session.started" || type === "session.branched"), documentState);
  return state.sessions.has(session) ? new DocumentView(state, session, () => undefined) : null;
}

/** The last session of the active branch of a document (EVENTS.md, "Sessions and branches"). */
export function activeBranch(events: readonly LedgerEvent[], document: Slug): Ulid | null {
  let head: Ulid | null = null;
  for (const { type, session, data } of events) {
    if (type === "session.started" && data.document === document && session && (head === null || head === data.continues?.session)) head = session;
    if (type === "document.branch_selected" && data.document === document) head = data.branch;
  }
  return head;
}

function algorithmsOf(events: readonly LedgerEvent[]): AlgorithmId[] {
  const named = events.flatMap(({ type, data }): AlgorithmId[] => {
    switch (type) {
      case "check.recorded": return [data.algorithm];
      case "fragments.segmented": return [data.segmenter];
      case "bibliography.recorded": return [data.parser];
      case "session.started": case "document.built": return Object.values(data.algorithms);
      default: return [];
    }
  });
  return [...new Set(named)].sort();
}

/** `ledger/head.json` (5.5). `null` if the chain has no such build, release or bibliography. */
export function headOf(items: readonly ChainItem[], choice: HeadChoice): BundleHead | null {
  const last = items.at(-1);
  if (!last) return null;
  const events = fullEvents(items);
  const common = {
    format: BUNDLE_FORMATS[choice.profile], head: { seq: last.seq, hash: last.hash }, algorithms: algorithmsOf(events), report: REPORT_VERSION,
    guarantees: { id: GUARANTEES_VERSION, entries: structuredClone(GUARANTEES) as BundleHead["guarantees"]["entries"], sha256: hashJson(GUARANTEES) },
  };
  if (choice.profile === "check-bib") {
    const [record, ...others] = events.filter((event) => event.type === "bibliography.recorded");
    if (!record || others.length > 0) return null;
    const { bibliography: id, file, format } = record.data;
    return { ...common, profile: "check-bib", bibliography: { id, file, format } };
  }
  const signed = choice.profile === "release" ? events.findLast((event) => event.type === "release.signed" && event.data.release === choice.release) as LedgerEvent<"release.signed"> | undefined : undefined;
  if (choice.profile === "release" && !signed) return null;
  const built = events.findLast((event) => event.type === "document.built" && (signed ? event.data.build === signed.data.build : event.data.branch === choice.branch)) as LedgerEvent<"document.built"> | undefined;
  if (!built?.doc) return null;
  const { document: slug, ir: { sha256: hash }, build, branch } = built.data;
  const history = historyOf(events, branch);
  if (!history) return null;
  const active = events.flatMap((event) => (event.type === "session.started" && history.has(event) ? [event.data.sandbox.active] : []));
  const about = {
    ...common, document: { slug, id: built.doc, hash, build, branch }, sandbox: active.length > 0 && active.every((one) => one) ? "active" as const : active.some((one) => one) ? "partly" as const : "none" as const,
    included: choice.included ?? NOTHING_PRIVATE,
  };
  return signed ? { ...about, profile: "release", release: { id: signed.data.release, signed: signed.hash } } : { ...about, profile: "draft" };
}
