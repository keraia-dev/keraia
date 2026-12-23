// SPDX-License-Identifier: AGPL-3.0-only

import { closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import { type LedgerEvent, LedgerPosition, check } from "@keraia/schema";
import { ChainScan, countLines } from "./chain.ts";
import { LedgerError, reading } from "./ledger-error.ts";
import { LedgerIndex } from "./ledger-index.ts";

export const EVENTS_FILE = "events.jsonl";
/** Position of the last event, updated after each append. It is what makes a cut tail visible. */
export const HEAD_FILE = "head";

/** Events checked, and events in the file. While these are being counted, `done` is 0 and `total` grows. `events` are those that this step added, up to the last complete command. */
export interface LoadProgress { readonly done: number; readonly total: number; readonly events: readonly LedgerEvent[] }

/** What the ledger is made of once every line was checked. `size` is the length of the checked file, and the first `proven` events are those up to the one the head names. */
export interface Loaded { events: LedgerEvent[]; index: LedgerIndex; proven: number; size: number; fd: number }

/** The most that one step reads. A line takes 5 to 20 µs, so a step takes some milliseconds. */
const STEP = { events: 500, bytes: 256 * 1024 };

/** Runs all steps at once, for callers that nobody waits for. */
export function finish<T>(steps: Generator<unknown, T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * Checks the lines of a file of `size` bytes in steps. The index knows the events of complete commands only, so
 * `recover` can go on from there. Whether the end is complete is for the caller to judge.
 */
export function* scanLedger(read: (from: number, length: number) => Uint8Array, size: number, step = STEP, forReading = false): Generator<LoadProgress, { chain: ChainScan; index: LedgerIndex }> {
  let total = 0;
  for (let at = 0; at < size; at += step.bytes) {
    total += countLines(read(at, Math.min(step.bytes, size - at)));
    yield { done: 0, total, events: [] };
  }
  const chain = new ChainScan(false);
  const index = new LedgerIndex();
  for (let length = step.bytes, known = 0; chain.end < size;) {
    const from = chain.end;
    chain.add(read(from, Math.min(length, size - from)), step.events);
    const events = chain.items.slice(known, known = chain.whole.count) as LedgerEvent[];
    // Whoever only reads needs no index, and an event that contradicts others is still what was written (WRITER-15).
    if (!forReading) for (const event of events) index.load(event);
    yield { done: chain.items.length, total, events };
    if (chain.end > from) length = step.bytes;
    else if (from + length < size) length *= 2; // a line longer than the piece
    else break; // a last line without its end
  }
  return { chain, index };
}

/**
 * Checks the whole ledger in `dir`, its end included, and leaves the file open. If that fails or is ended early, the file is closed.
 * With `isWritten`, which is asked if the end is incomplete, a command that its writer has not finished is left out. With
 * `r` nobody will write, so events that contradict each other are no reason to refuse, and the index stays empty.
 */
export function* readLedger(dir: string, flags: "r" | "r+", isWritten = () => false): Generator<LoadProgress, Loaded> {
  // First the head: next to a writer the events are then ahead of it, and never behind.
  const head = readHead(dir);
  const fd = openEvents(dir, flags);
  let loaded: Loaded | undefined;
  try {
    const { size } = fstatSync(fd);
    const { chain, index } = yield* scanLedger((from, length) => readAt(dir, fd, from, length), size, STEP, flags === "r");
    const isWhole = chain.whole.end === size && size > 0;
    if (isWhole || !isWritten()) chain.assertWhole(size);
    const events = (isWhole ? chain.items : chain.items.slice(0, chain.whole.count)) as LedgerEvent[];
    return loaded = { events, index, proven: checkHead(head, events), size, fd };
  } finally {
    if (!loaded) closeSync(fd);
  }
}

export function openEvents(dir: string, flags: "r" | "r+"): number {
  try {
    return openSync(join(dir, EVENTS_FILE), flags);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") throw new LedgerError("missing", `there is no ledger in ${dir}`, { cause });
    throw cause;
  }
}

/** The whole file in memory, for `recover`, which writes it anew. */
export function readEvents(dir: string): Uint8Array {
  const fd = openEvents(dir, "r");
  try {
    return readAt(dir, fd, 0, fstatSync(fd).size);
  } finally {
    closeSync(fd);
  }
}

/** Shorter than `length` only if the file is. */
function readAt(dir: string, fd: number, from: number, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let done = 0;
  reading(join(dir, EVENTS_FILE), () => {
    for (let count = -1; count !== 0 && done < length; done += count) count = readSync(fd, bytes, done, length - done, from + done);
  });
  return bytes.subarray(0, done);
}

/** The recorded end of the ledger, or why there is none. */
export type Head = LedgerPosition | "missing" | "damaged";

export function readHead(dir: string): Head {
  let text: string;
  try {
    text = reading(join(dir, HEAD_FILE), () => readFileSync(join(dir, HEAD_FILE), "utf8"));
  } catch (cause) {
    if (cause instanceof LedgerError) throw cause;
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    // A file that is there but cannot be read is not lost: this has to be fixed first, not accepted.
    throw new LedgerError("head_mismatch", `cannot read ${HEAD_FILE}: ${(cause as Error).message}`, { cause });
  }
  try {
    const checked = check(LedgerPosition, JSON.parse(text));
    return checked.ok ? checked.value : "damaged";
  } catch {
    return "damaged";
  }
}

/**
 * `recover` puts the events in place first and the head after them. If it was killed in between, the head still names an
 * event that is gone, and the last event says that a person has accepted the loss of exactly that one.
 */
export function isAcceptedLoss({ seq, hash }: LedgerPosition, events: readonly LedgerEvent[]): boolean {
  const last = events.at(-1);
  return last?.type === "ledger.recovered" && last.data.lost?.head.seq === seq && last.data.lost.head.hash === hash;
}

/** Returns how many events the head vouches for. */
export function checkHead(head: Head, events: readonly LedgerEvent[]): number {
  if (typeof head === "string") throw new LedgerError("head_mismatch", `${HEAD_FILE} is ${head}, so nothing proves that no events are missing at the end`, { facts: { head } });
  const { seq, hash } = head;
  if (isAcceptedLoss(head, events)) return events.length - 1;
  if (seq >= events.length) throw new LedgerError("truncated", `the ledger ends at event ${events.length - 1}, but event ${seq} was recorded`, { facts: { expected: seq, found: events.length - 1 } });
  if (events[seq]!.hash !== hash) throw new LedgerError("head_mismatch", `event ${seq} is not the one ${HEAD_FILE} names`, { facts: { head: "other_ledger" } });
  return seq + 1;
}
