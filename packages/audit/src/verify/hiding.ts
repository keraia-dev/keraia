// SPDX-License-Identifier: AGPL-3.0-only

// What a bundle hides, and whether it has an end (docs/bundle-format.md, section 6). Then its blobs (section 7).

import { type BlobRef, type BundleHead, type EventType, type LedgerEvent, SALTED_CLASSES, type Sha256, type VerifyReport } from "@keraia/schema";
import { blobsOf, namedBlobs } from "../bundle/blobs.ts";
import { EXCLUDED_PATH, blobPath } from "../bundle/files.ts";
import { NOTHING_PRIVATE, historyOf } from "../bundle/head.ts";
import type { Pace } from "../bundle/limits.ts";
import { type ChainItem, definersOf, definitionsOf, fullEvents, isFull, keyOf, referencesOf } from "../bundle/refs.ts";
import { endOfCommand } from "../bundle/select.ts";
import { jcs, sha256 } from "@keraia/kernel/core";
import type { Findings } from "./findings.ts";

const NEVER: ReadonlySet<EventType> = new Set(["project.initialized", "glossary.updated", "ledger.recovered", "ledger.lock_recovered"]);
const ofDocument = (head: BundleHead, { doc }: ChainItem): "this" | "other" | "none" => (doc === null ? "none" : head.profile !== "check-bib" && doc === head.document.id ? "this" : "other");

/** 6.1 and 6.2: stubs where none may be, and references that lead to a stub or to nothing. `countEntries` counts those of a bibliography. */
export async function checkRedaction(items: readonly ChainItem[], head: BundleHead, countEntries: (bibliography: string) => number | undefined, findings: Findings, pace: Pace): Promise<VerifyReport["hidden"]> {
  const wrong = (item: ChainItem, detail: string) => findings.add("redaction", "stub_not_allowed", { seq: item.seq, detail });
  const mayBranch = head.profile === "check-bib" ? () => false : otherBranches(items, head);
  const hidden = new Map<string, VerifyReport["hidden"][number]>();
  const [defined, stubs] = [new Set<string>(), new Set<EventType>()];
  // The kernel gives a claim its handle right before it records the claim.
  const claims = new Set(fullEvents(items).flatMap((event) => (event.type === "claim.asserted" ? definitionsOf(event).map(keyOf) : [])));
  for (const item of items) {
    if (!isFull(item)) {
      const { type } = item;
      const document = ofDocument(head, item);
      const count = hidden.get(`${document} ${type}`) ?? { document, type, count: 0 };
      hidden.set(`${document} ${type}`, { ...count, count: count.count + 1 });
      stubs.add(type);
      if (head.profile === "check-bib") wrong(item, "the check of a bibliography hides nothing");
      else if (NEVER.has(type) || (document === "this" && (type === "document.created" || type === "document.branch_selected"))) wrong(item, `${type} is never hidden`);
      else if (document === "this" && !mayBranch(item)) wrong(item, `an event of this document is hidden (${type}), and no other branch of it is`);
      continue;
    }
    // A session may begin with the event that names it, and an event may name what it records itself.
    const own = definitionsOf(item).map(keyOf);
    for (const thing of referencesOf(item)) {
      if (defined.has(keyOf(thing)) || own.includes(keyOf(thing)) || (item.type === "handle.issued" && claims.has(keyOf(thing)))) continue;
      const isHidden = definersOf(thing.kind).some((type) => stubs.has(type));
      findings.add("redaction", isHidden ? "refers_to_hidden" : "refers_to_nothing", { seq: item.seq, detail: `${thing.kind} ${thing.id.slice(0, 100)}` });
    }
    if (item.type === "check.recorded" && "bibliography" in item.data.target) {
      const { bibliography, entry } = item.data.target;
      const count = countEntries(bibliography);
      if (count !== undefined && entry >= count) findings.add("redaction", "refers_to_nothing", { seq: item.seq, detail: `entry ${entry} of a list with ${count}` });
    }
    for (const key of own) defined.add(key);
    await pace.step();
  }
  if (head.profile !== "check-bib") for (const { seq, data } of withoutConversation(fullEvents(items), head)) findings.add("redaction", "refers_to_hidden", { seq, detail: `conversation of the question ${data.invocation}` });
  const list = [...hidden].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, count]) => count);
  if (list.length > 0) findings.add("redaction", "hidden_events", { detail: `${list.reduce((sum, { count }) => sum + count, 0)} events are hidden` });
  return ["this", "other", "none"].flatMap((document) => list.filter((one) => one.document === document));
}

const ANSWERED: ReadonlySet<EventType> = new Set(["model.responded", "session.paused"]);

/**
 * Answers of a colleague whose conversation is not here. It may have been of the family of the auditor, and that would
 * go unnoticed. The question has to be in a conversation of this history, and behind it who answered, or that nobody did.
 */
function withoutConversation(events: readonly LedgerEvent[], head: Exclude<BundleHead, { profile: "check-bib" }>): LedgerEvent<"tool.completed">[] {
  const history = historyOf(events, head.document.branch)!;
  const asked = new Set(events.flatMap(({ type, data }) => (type === "tool.called" && data.tool === "ask_colleague" ? [data.invocation] : [])));
  return events.filter((event): event is LedgerEvent<"tool.completed"> => {
    if (event.type !== "tool.completed" || !asked.has(event.data.invocation) || !history.has(event)) return false;
    const question = events.find(({ type, data }) => type === "input.received" && data.asked === event.data.invocation);
    return !question || history.has(question) || !history.covers(question) || !events.some(({ type, session, seq }) => session === question.session && seq > question.seq && seq < event.seq && ANSWERED.has(type));
  });
}

/**
 * Only the events of another branch of this document have a reason to be hidden. Another branch begins with a session that is
 * hidden itself or not in the history, or it is what a session went on to do after the history had left it.
 */
function otherBranches(items: readonly ChainItem[], head: Exclude<BundleHead, { profile: "check-bib" }>): (stub: ChainItem) => boolean {
  const events = fullEvents(items);
  const history = historyOf(events, head.document.branch)!;
  const begin = items.find((item) => (item.type === "session.started" || item.type === "session.branched") && item.doc === head.document.id && (!isFull(item) || !history.covers(item)))?.seq ?? Infinity;
  const sessions = new Set(events.flatMap(({ session }) => (session !== undefined && history.has({ seq: 0, session }) ? [session] : [])));
  sessions.delete(head.document.branch);
  let left = Infinity;
  for (const session of sessions) {
    const own = events.filter((event) => event.session === session && history.has(event));
    // Behind its end a session has nothing that could be hidden.
    if (!own.some(({ type }) => type === "session.ended")) left = Math.min(left, own.at(-1)?.seq ?? Infinity);
  }
  return ({ seq }) => seq >= begin || seq > left;
}

/** 6.4 */
export function checkEnd(items: readonly ChainItem[], head: BundleHead, findings: Findings): void {
  const events = fullEvents(items);
  for (const { type, seq, data } of events) {
    if (type !== "ledger.recovered") continue;
    if (data.lost) findings.add("completeness", "events_lost", { seq, detail: `the events from ${data.lost.from} to ${data.lost.head.seq} are gone, and a person accepted it` });
    if (data.unprovenEnd) findings.add("completeness", "unproven_end", { seq, detail: "up to here nobody can say that the ledger was complete" });
  }
  const after = (seq: number, what: string) => findings.add("completeness", "events_after_end", { seq, detail: `events behind ${what}` });
  if (head.profile === "check-bib") {
    const end = events.findLast(({ type, session }) => type === "session.ended" && session === undefined);
    if (!end) findings.add("completeness", "no_closing_event", { effect: "breaks", detail: "the check has no end, so entries may be missing" });
    else if (end.seq !== items.length - 1) after(end.seq + 1, "the end of the check");
    return;
  }
  const hasEnd = events.some(({ type, session }) => type === "session.ended" && session === head.document.branch);
  const open = () => findings.add("completeness", "no_closing_event", { effect: "opens", detail: "the last session has no end: events may have been cut off, and nothing says so" });
  if (head.profile === "draft") { if (!hasEnd) open(); return; }
  const signed = events.findLast((event) => event.type === "release.signed" && event.data.release === head.release.id)!;
  const end = endOfCommand(signed);
  if (end < items.length) after(end, "the signature");
  if (!hasEnd && items.some((item) => !isFull(item) && item.doc === head.document.id)) open();
}

/** Section 7. `present` are the hashes in the names of the blobs, with the hash that their bytes have. Returns the texts of sources that are left out. */
export function checkBlobs(items: readonly ChainItem[], head: BundleHead, present: ReadonlyMap<Sha256, { sha256: Sha256; bytes: number }>, excludedFile: Sha256 | undefined, findings: Findings): BlobRef[] {
  const texts: BlobRef[] = [];
  const at = (hash: Sha256) => ({ path: `data/${blobPath(hash)}` });
  const named = namedBlobs(items);
  const { included, excluded } = blobsOf(items, head.profile === "check-bib" ? NOTHING_PRIVATE : head.included);
  for (const [hash, found] of present) {
    if (found.sha256 !== hash) findings.add("blobs", "wrong_blob", { ...at(hash), detail: "the content does not have the hash in the name" });
    else if (named.get(hash)?.some(({ ref }) => (SALTED_CLASSES as readonly string[]).includes(ref.class)) && found.bytes < 16) findings.add("blobs", "wrong_blob", { ...at(hash), detail: "shorter than its salt" });
    if (!named.has(hash)) findings.add("blobs", "blob_not_named", at(hash));
  }
  const missing = included.filter((hash) => !present.has(hash));
  const isAsExpected = excludedFile === (excluded.length === 0 ? undefined : sha256(excluded.map((line) => `${jcs(line)}\n`).join("")));
  // A list that differs says of some blob what is not so: that it is left out, why, or nothing at all.
  if (!isAsExpected) findings.add("blobs", "wrong_exclusion", { path: `data/${EXCLUDED_PATH}`, detail: "the list of blobs that are left out is not the one that the ledger gives" });
  for (const hash of missing) if (isAsExpected || excludedFile === undefined) findings.add("blobs", "blob_missing", { ...at(hash), detail: "the blob belongs in the bundle and is not there" });
  for (const { blob, reason } of excluded) {
    if (present.has(blob.sha256)) findings.add("blobs", reason === "not_selected" ? "wrong_exclusion" : "may_not_be_shared", { ...at(blob.sha256), detail: reason === "not_selected" ? `a blob of the class ${blob.class} that the bundle says it leaves out` : "a text that may not be passed on" });
    else if (blob.class === "source_text") texts.push(blob);
  }
  checkLicenses(fullEvents(items), findings);
  return texts;
}

/** What may be passed on in full is for the policy to say, and not for whoever writes the snapshot down. */
function checkLicenses(events: readonly LedgerEvent[], findings: Findings): void {
  const allowed = new Set(events.flatMap(({ type, data }) => (type === "policy.recorded" ? data.policy.release.full_snapshot_licenses : [])));
  for (const { type, seq, data } of events) {
    if (type === "snapshot.stored" && data.redistributable && !(data.license.spdx !== null && allowed.has(data.license.spdx))) findings.add("blobs", "may_not_be_shared", { seq, source: data.source, detail: `no policy allows to pass on texts under ${data.license.spdx ?? "an unknown license"}` });
  }
}
