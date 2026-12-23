// SPDX-License-Identifier: AGPL-3.0-only

import { type LedgerEvent, RedactedEvent, type Sha256, assertEvent, check } from "@keraia/schema";
import { hashJson, sha256 } from "./hash.ts";
import { jcs } from "./jcs.ts";
import { LedgerError } from "./ledger-error.ts";

/** `prev` of the first event. */
export const GENESIS: Sha256 = sha256("keraia:ledger:v1");

const LF = 0x0a;

export function readChain(bytes: Uint8Array, options: { allowRedacted: true }): (LedgerEvent | RedactedEvent)[];
export function readChain(bytes: Uint8Array): LedgerEvent[];
/**
 * Strict reading of `events.jsonl`: every line must be byte for byte the canonical form of a
 * valid event that continues the chain. Throws at the first line that is not.
 *
 * A chain says nothing about its own end: whoever needs that compares the last event with a
 * head stored elsewhere (`Ledger` does; for bundles it is `head.json`).
 */
export function readChain(bytes: Uint8Array, options: { allowRedacted?: boolean } = {}): (LedgerEvent | RedactedEvent)[] {
  const items: (LedgerEvent | RedactedEvent)[] = [];
  let prev = GENESIS;
  for (let start = 0; start < bytes.length;) {
    const line = items.length;
    const end = bytes.indexOf(LF, start);
    if (end < 0) throw new LedgerError("torn", "incomplete last line", { line });
    const item = readLine(bytes.subarray(start, end), line, options.allowRedacted ?? false);
    if (item.seq !== line) throw new LedgerError("corrupt", `seq is ${item.seq}`, { line });
    if (item.prev !== prev) throw new LedgerError("corrupt", "prev is not the hash of the previous event", { line });
    items.push(deepFreeze(item));
    prev = item.hash;
    start = end + 1;
  }
  if (items.length === 0) throw new LedgerError("corrupt", "the ledger is empty");
  return items;
}

function readLine(bytes: Uint8Array, line: number, allowRedacted: boolean): LedgerEvent | RedactedEvent {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const value: unknown = JSON.parse(text);
    if (jcs(value) !== text) throw new Error("not in canonical form");
    if (allowRedacted && check(RedactedEvent, value).ok) return value as RedactedEvent;
    assertEvent(value);
    const { hash, ...body } = value;
    if (hashJson(body) !== hash) throw new Error("hash does not match the content");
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
