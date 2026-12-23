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
  const chain = new ChainScan(options.allowRedacted ?? false);
  chain.add(bytes);
  chain.assertWhole(bytes.length);
  return chain.items;
}

/** The check behind `readChain`, for a file that arrives in pieces. */
export class ChainScan {
  /** Items of all complete lines, and the byte where they end. */
  readonly items: (LedgerEvent | RedactedEvent)[] = [];
  end = 0;
  /** The same up to the last complete command. */
  whole = { count: 0, end: 0 };
  readonly #allowRedacted: boolean;
  #batch: Batch = { first: -1, last: -1 };
  #prev = GENESIS;

  constructor(allowRedacted: boolean) {
    this.#allowRedacted = allowRedacted;
  }

  /** Checks the complete lines, `limit` at most, of a piece that begins at `end`. Moves `end` behind them. */
  add(piece: Uint8Array, limit = Infinity): void {
    const from = this.end;
    for (let left = limit; left > 0; left--) {
      const start = this.end - from;
      const stop = piece.indexOf(LF, start);
      if (stop < 0) return;
      const line = this.items.length;
      const item = readLine(piece.subarray(start, stop), { line, prev: this.#prev, allowRedacted: this.#allowRedacted });
      if (item.seq !== line) throw new LedgerError("corrupt", `seq is ${item.seq}`, { line });
      if (item.prev !== this.#prev) throw new LedgerError("corrupt", "prev is not the hash of the previous event", { line });
      this.#batch = follow(this.#batch, item);
      this.items.push(deepFreeze(item));
      this.#prev = item.hash;
      this.end = from + stop + 1;
      if (this.#batch.last < this.items.length) this.whole = { count: this.items.length, end: this.end };
    }
  }

  /** Refuses a file of `size` bytes that does not end with a complete command. */
  assertWhole(size: number): void {
    const { items, whole } = this;
    const facts = { tailBytes: size - whole.end };
    if (this.end < size) throw new LedgerError("torn", "incomplete last line", { line: items.length, facts });
    if (whole.count < items.length) throw new LedgerError("torn", `the last command is incomplete, only ${items.length - whole.count} of its events were written`, { line: whole.count, facts });
    if (items.length === 0) throw new LedgerError("corrupt", "the ledger is empty");
  }
}

export function countLines(bytes: Uint8Array): number {
  let count = 0;
  for (let at = bytes.indexOf(LF); at >= 0; at = bytes.indexOf(LF, at + 1)) count++;
  return count;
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
  if ((!continues && first <= batch.last) || last < seq) throw new LedgerError("corrupt", "the event does not fit into the command it names, or interrupts another one", { line: seq });
  return { first, last, ...(command && { key: command.key, fingerprint: command.fingerprint }) };
}

interface Place { line: number; prev: Sha256; allowRedacted: boolean }

function readLine(bytes: Uint8Array, { line, prev, allowRedacted }: Place): LedgerEvent | RedactedEvent {
  let text: string | undefined;
  let value: unknown;
  try {
    text = UTF8.decode(bytes);
    value = JSON.parse(text);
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
    if (isFromLaterVersion(value, text, { line, prev })) throw new LedgerError("too_new", `written by a newer version of this program: the chain is intact, the content is unknown (${(cause as Error).message})`, { line, facts: { type: value.type }, cause });
    throw new LedgerError("corrupt", (cause as Error).message, { line, cause });
  }
}

/** What the serializer of the header relies on, for an event no schema has checked. */
const HEADER: Readonly<Record<string, RegExp>> = {
  id: /^[0-9A-Z]{26}$/, session: /^[0-9A-Z]{26}$/, hash: /^sha256:[0-9a-f]{64}$/, prev: /^sha256:[0-9a-f]{64}$/, ts: /^[0-9TZ:.-]{1,40}$/, doc: /^[0-9a-f]{32}$/, type: /^[a-z_]+(\.[a-z_]+)*$/,
};

/**
 * Whether a refused line is no damage: its place in the chain is right, and either it has the hash and the form of an
 * event with content this program does not know, or it says that it has a later format. One changed byte can say that
 * too, but then the hash is still that of version 1.
 */
function isFromLaterVersion(value: unknown, text: string | undefined, { line, prev }: Omit<Place, "allowRedacted">): value is { type: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const event = value as LedgerEvent;
  if (event.seq !== line || event.prev !== prev || !Object.entries(HEADER).every(([field, form]) => {
    const said = (value as Record<string, unknown>)[field];
    return typeof said === "string" ? form.test(said) : (field === "session" && said === undefined) || (field === "doc" && said === null);
  })) return false;
  try {
    const { hash, line: canonical } = sealEvent(event);
    if (hash === event.hash) return canonical === text;
  } catch {
    // No event of version 1 has such values.
  }
  return Number.isSafeInteger(event.v) && event.v > 1;
}

/** Events are shared by every projection; one that changed them would make memory differ from the file. */
export function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}
