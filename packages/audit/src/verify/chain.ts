// SPDX-License-Identifier: AGPL-3.0-only

// The chain of a bundle (docs/bundle-format.md, section 5). `readChain` of the kernel stops at the first line that is
// wrong and has one word for it; a reader of a bundle wants to know what is wrong, and with every line.

import { type BundleProfile, type DocumentId, type LedgerEvent, PROJECT_EVENTS, RedactedEvent, type SessionCounts, type Sha256, type Ulid, assertEvent, check } from "@keraia/schema";
import { deepFreeze, sealEvent } from "@keraia/kernel/core";
import { GENESIS, hashJson, jcs } from "@keraia/kernel/core";
import { LIMITS, type Pace } from "../bundle/limits.ts";
import { type ChainItem, isFull, isShared } from "../bundle/refs.ts";
import { isTooDeep } from "./container.ts";
import type { Findings } from "./findings.ts";

type Trouble = "bad_line" | "not_jcs" | "schema" | "wrong_hash";
/** What is wrong with a line itself. */
class Bad extends Error {
  readonly code: Trouble;
  /** What the line says of itself, for the lines behind it. */
  readonly seq: number | undefined;
  readonly hash: Sha256 | undefined;
  constructor(code: Trouble, message: string, value?: unknown) {
    super(message);
    this.code = code;
    const { seq, hash } = (value ?? {}) as { seq?: unknown; hash?: unknown };
    this.seq = typeof seq === "number" ? seq : undefined;
    this.hash = typeof hash === "string" ? hash as Sha256 : undefined;
  }
}

const LF = 0x0a;
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const EVENTS = "data/ledger/events.jsonl";

/** All lines that are events, in order. Where a line is none, the chain has failed, and nothing is built on the rest. */
export async function readEvents(bytes: Uint8Array, findings: Findings, pace: Pace, onProgress: (done: number, total: number) => void): Promise<ChainItem[]> {
  const items: ChainItem[] = [];
  let [line, position, prev]: [number, number, Sha256 | undefined] = [0, 0, GENESIS];
  if (bytes.length === 0) findings.add("chain", "bad_line", { path: EVENTS, detail: "the ledger is empty" });
  for (let at = 0; at < bytes.length; line++) {
    const end = bytes.indexOf(LF, at);
    const content = bytes.subarray(at, end < 0 ? bytes.length : end);
    at = end < 0 ? bytes.length : end + 1;
    if (line >= LIMITS.lines) { findings.add("container", "limit_exceeded", { path: EVENTS, detail: `more than ${LIMITS.lines} lines` }); return items; }
    if (content.length > LIMITS.line || isTooDeep(content)) { findings.add("container", "limit_exceeded", { path: EVENTS, seq: line, detail: "a line is too long or nested too deep" }); return items; }
    if (end < 0) findings.add("chain", "bad_line", { path: EVENTS, seq: line, detail: "the last line has no end" });
    let known: { seq: number | undefined; prev?: Sha256; hash: Sha256 | undefined };
    try {
      const item = readLine(content);
      items.push(deepFreeze(item));
      known = item;
    } catch (error) {
      if (!(error instanceof Bad)) throw error;
      findings.add("chain", error.code, { path: EVENTS, seq: line, detail: error.message });
      known = error;
    }
    if (known.seq !== undefined && known.seq !== position) findings.add("chain", "wrong_position", { path: EVENTS, seq: line, detail: `the event says that it is number ${known.seq}, and it should be ${position}` });
    if (known.prev !== undefined && prev !== undefined && known.prev !== prev) findings.add("chain", "broken_link", { path: EVENTS, seq: line, detail: "prev is not the hash of the event before" });
    [position, prev] = [(known.seq ?? position) + 1, known.hash];
    if (line % 200 === 0) onProgress(at, bytes.length);
    await pace.step();
  }
  return items;
}

function readLine(bytes: Uint8Array): ChainItem {
  if (bytes.length === 0) throw new Bad("bad_line", "an empty line");
  let value: unknown;
  let text: string;
  try {
    text = UTF8.decode(bytes);
    // A byte order mark is no JSON, so it ends here, too.
    value = JSON.parse(text);
  } catch (error) {
    throw new Bad("bad_line", (error as Error).message.slice(0, 200));
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Bad("bad_line", "a line has to be an object");
  let canonical: string | undefined;
  try { canonical = jcs(value); } catch { /* a value that has no canonical form */ }
  if (canonical !== text) throw new Bad("not_jcs", "the line is not the canonical form of its value", value);
  if (isStub(value)) {
    const { v, seq, prev, type, doc, body, hash } = value;
    if (hashJson({ v, seq, prev, type, doc, body }) !== hash) throw new Bad("wrong_hash", "the hash is not that of the stub", value);
    return value;
  }
  try {
    assertEvent(value);
  } catch (error) {
    throw new Bad("schema", (error as Error).message.slice(0, 300), value);
  }
  if (sealEvent(value).hash !== value.hash) throw new Bad("wrong_hash", "the hash is not that of the event", value);
  return value;
}

/** A type that may never be hidden is no fault of the line. The step `redaction` says that it must not be there. */
const isStub = (value: object): value is RedactedEvent => check(RedactedEvent, "type" in value && (value.type === "ledger.recovered" || value.type === "ledger.lock_recovered") ? { ...value, type: "glossary.updated" } : value).ok;

const noCounts = (): SessionCounts => ({ events: 0, claims: 0, checks: { pass: 0, fail: 0, inconclusive: 0 } });
function count(counts: SessionCounts, { type, data }: LedgerEvent): void {
  counts.events++;
  if (type === "claim.asserted") counts.claims++;
  if (type === "check.recorded") counts.checks[data.verdict]++;
}
export function countsOf(events: Iterable<LedgerEvent>): SessionCounts {
  const counts = noCounts();
  for (const event of events) count(counts, event);
  return counts;
}

/** What full events say about each other (5.4). A stub is no reason to refuse what depends on it. */
export function checkRecords(items: readonly ChainItem[], profile: BundleProfile, findings: Findings): void {
  const documents = new Map<string, DocumentId>();
  const slugs = new Map<DocumentId, string>();
  const sessions = new Map<Ulid, DocumentId | null>();
  const counts = new Map<Ulid | undefined, SessionCounts>();
  const commands = new Map<string, number>();
  let command = { first: -1, last: -1, from: -1, key: "", fingerprint: "" };
  const wrong = (code: "wrong_document" | "broken_command" | "wrong_counts" | "wrong_hash", seq: number, detail: string) => findings.add("chain", code, { path: EVENTS, seq, detail });

  const first = items[0];
  if (first && (first.type !== "project.initialized" || (isFull(first) && first.data.kind !== (profile === "check-bib" ? "check-bib" : "project")))) wrong("wrong_document", 0, "the ledger does not begin with project.initialized of the right kind");
  // The check of a bibliography hides nothing. Where it does, the stub is the fault, and not the counts that miss it.
  const mayCount = profile !== "check-bib" || items.every(isFull);
  for (const item of items) {
    if (!isFull(item)) continue;
    const { seq, type, doc, session, data } = item;
    if (type === "project.initialized" && seq !== 0) wrong("wrong_document", seq, "a second beginning");

    const slug = (data as { document?: string }).document;
    if (slug !== undefined && !PROJECT_EVENTS.includes(type)) {
      if (doc === null || (documents.get(slug) ?? doc) !== doc || (slugs.get(doc) ?? slug) !== slug) wrong("wrong_document", seq, `the document ${slug} has another ID`);
      else { documents.set(slug, doc); slugs.set(doc, slug); }
    }
    if (session !== undefined) {
      if (!sessions.has(session) && slug === undefined && !isShared(item)) wrong("wrong_document", seq, "the first event of a session does not say which document it is about");
      if ((sessions.get(session) ?? doc) !== doc) wrong("wrong_document", seq, "the event belongs to another document than its session");
      if (!sessions.has(session)) sessions.set(session, doc);
    }

    // Stubs hide their command, so there only has to be room for them.
    const { key = "", fingerprint = "", index = 0, count: size = 1 } = item.command ?? {};
    const [from, to] = [seq - index, seq - index + size - 1];
    if (!item.command || from !== command.first || to !== command.last || key !== command.key || fingerprint !== command.fingerprint) {
      if (from <= command.last || index >= size) wrong("broken_command", seq, "the event does not fit into its command, or interrupts another one");
      else if (item.command && commands.has(key)) wrong("broken_command", seq, `event ${commands.get(key)} has the same command`);
      command = { first: from, last: to, from: seq, key, fingerprint };
      if (item.command) commands.set(key, seq);
    }

    const counted = counts.get(session) ?? noCounts();
    counts.set(session, counted);
    if (type === "session.ended" && mayCount && jcs(data.counts) !== jcs(counted)) wrong("wrong_counts", seq, `the session says ${jcs(data.counts)}, and the bundle has ${jcs(counted)}`);
    count(counted, item);

    if ((type === "config.recorded" && hashJson(data.config) !== data.hash) || (type === "policy.recorded" && hashJson(data.policy) !== data.hash)) wrong("wrong_hash", seq, "the settings do not have the hash next to them");
  }
  if (command.last >= items.length) wrong("broken_command", command.from, "the ledger ends inside of a command");
}
