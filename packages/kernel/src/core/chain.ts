// SPDX-License-Identifier: AGPL-3.0-only

import { type LedgerEvent, RedactedEvent, type Sha256, assertEvent, check } from "@keraia/schema";
import { sha256 } from "./hash.ts";
import { jcs } from "./jcs.ts";
import { LedgerError } from "./ledger-error.ts";

/** `prev` of the first event. */
export const GENESIS: Sha256 = sha256("keraia:ledger:v1");

const LF = 0x0a;
/** Keeps a byte order mark, so that a line starting with one is not canonical. */
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Hash and canonical line of an event. The hash has two levels: `body` covers what happened, and `hash`
 * covers the public header with `body` in it. A stub can then hide the body and still be checked.
 *
 * `body` is not stored in the line: a stored copy would have to be compared with the content, and a
 * reader that forgets to compare would accept any content. Whoever derives it cannot make that mistake.
 *
 * The event must have passed the schema: its IDs, hashes and times then contain nothing that JSON escapes,
 * and `actor`, `command` and `data` are the only parts that need the general serializer.
 */
export function sealEvent({ actor, command, data, doc, id, prev, seq, session, ts, type }: LedgerEvent): { body: Sha256; hash: Sha256; line: string } {
  const what = `{"actor":${jcs(actor)}${command === undefined ? "" : `,"command":${jcs(command)}`},"data":${jcs(data)}`;
  const when = `${session === undefined ? "" : `,"session":"${session}"`},"ts":"${ts}"`;
  const body = sha256(`${what},"id":"${id}"${when}}`);
  const hash = headerHash({ seq, prev, type, doc, body });
  return { body, hash, line: `${what},"doc":${docJson(doc)},"hash":"${hash}","id":"${id}","prev":"${prev}","seq":${seq}${when},"type":"${type}","v":1}` };
}

const docJson = (doc: string | null): string => (doc === null ? "null" : `"${doc}"`);

/** Hash of the JCS of the header, `{v, seq, prev, type, doc, body}`. */
const headerHash = ({ seq, prev, type, doc, body }: Pick<RedactedEvent, "seq" | "prev" | "type" | "doc" | "body">): Sha256 =>
  sha256(`{"body":"${body}","doc":${docJson(doc)},"prev":"${prev}","seq":${seq},"type":"${type}","v":1}`);

/** The stub that stands for an event in a bundle that must not disclose it. */
export function redactEvent(event: LedgerEvent): RedactedEvent {
  const { seq, prev, type, doc, hash } = event;
  return { v: 1, seq, prev, type, doc, body: sealEvent(event).body, hash, redacted: true };
}

export function readChain(bytes: Uint8Array, options: { allowRedacted: true }): (LedgerEvent | RedactedEvent)[];
export function readChain(bytes: Uint8Array): LedgerEvent[];
/**
 * Strict reading of `events.jsonl`: every line must be byte for byte the canonical form of a
 * valid event that continues the chain, and every command must be complete. Throws at the first
 * line that is wrong.
 *
 * A chain says nothing about its own end: whoever needs that compares the last event with a
 * head stored elsewhere (`Ledger` does; for bundles it is `head.json`).
 */
export function readChain(bytes: Uint8Array, options: { allowRedacted?: boolean } = {}): (LedgerEvent | RedactedEvent)[] {
  const { items, whole, end } = scanChain(bytes, options.allowRedacted ?? false);
  if (end < bytes.length) throw new LedgerError("torn", "incomplete last line", { line: items.length });
  if (whole.count < items.length) throw new LedgerError("torn", `the last command is incomplete, only ${items.length - whole.count} of its events were written`, { line: whole.count });
  if (items.length === 0) throw new LedgerError("corrupt", "the ledger is empty");
  return items;
}

/** Items of all complete lines and the byte where they end; `whole` is the same up to the last complete command. */
export function scanChain(bytes: Uint8Array, allowRedacted: boolean): { items: (LedgerEvent | RedactedEvent)[]; end: number; whole: { count: number; end: number } } {
  const items: (LedgerEvent | RedactedEvent)[] = [];
  let whole = { count: 0, end: 0 };
  let batch: Batch = { first: -1, last: -1 };
  let prev = GENESIS;
  let start = 0;
  for (let end = bytes.indexOf(LF); end >= 0; end = bytes.indexOf(LF, start)) {
    const line = items.length;
    const item = readLine(bytes.subarray(start, end), line, allowRedacted);
    if (item.seq !== line) throw new LedgerError("corrupt", `seq is ${item.seq}`, { line });
    if (item.prev !== prev) throw new LedgerError("corrupt", "prev is not the hash of the previous event", { line });
    batch = follow(batch, item);
    items.push(deepFreeze(item));
    prev = item.hash;
    start = end + 1;
    if (batch.last < items.length) whole = { count: items.length, end: start };
  }
  return { items, end: start, whole };
}

/** The events that one command wrote, by `seq`. An event without a command is a batch of its own. */
interface Batch { first: number; last: number; key?: string; fingerprint?: string }

/**
 * The batch an item belongs to. A command is all there or not there at all, so its events must follow each
 * other without a gap. Stubs hide their command; the visible events around them must still leave room for it.
 */
function follow(batch: Batch, item: LedgerEvent | RedactedEvent): Batch {
  if ("redacted" in item) return batch;
  const { seq, command } = item;
  const first = seq - (command?.index ?? 0);
  const last = first + (command?.count ?? 1) - 1;
  const continues = first === batch.first && last === batch.last && command !== undefined && command.key === batch.key && command.fingerprint === batch.fingerprint;
  if (!continues && (first <= batch.last || last < seq)) throw new LedgerError("corrupt", "the event does not fit into the command it names, or interrupts another one", { line: seq });
  return { first, last, ...(command && { key: command.key, fingerprint: command.fingerprint }) };
}

function readLine(bytes: Uint8Array, line: number, allowRedacted: boolean): LedgerEvent | RedactedEvent {
  try {
    const text = UTF8.decode(bytes);
    const value: unknown = JSON.parse(text);
    if (allowRedacted && check(RedactedEvent, value).ok) {
      const stub = value as RedactedEvent;
      if (jcs(stub) !== text) throw new Error("not in canonical form");
      if (headerHash(stub) !== stub.hash) throw new Error("hash does not match the stub");
      return stub;
    }
    assertEvent(value);
    const { hash, line: canonical } = sealEvent(value);
    if (hash !== value.hash) throw new Error("hash does not match the content");
    if (canonical !== text) throw new Error("not in canonical form");
    return value;
  } catch (cause) {
    throw new LedgerError("corrupt", (cause as Error).message, { line, cause });
  }
}

/** Events are shared by every projection; one that changed them would make memory differ from the file. */
export function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}
