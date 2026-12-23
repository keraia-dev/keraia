// SPDX-License-Identifier: AGPL-3.0-only

import type { LedgerPosition } from "@keraia/schema";
import type { AttemptText } from "./live-text.ts";

/** A frame that all live connections share. */
export interface SharedFrame {
  readonly bytes: Uint8Array;
  /** Position of a ledger event. */
  readonly at?: LedgerPosition;
  /** The text that this event ends. Whoever has read a part of it and is not slow gets the rest first. */
  readonly ends?: AttemptText | undefined;
  /** What a frame that is no fact is about. A later one about the same takes its place. */
  readonly subject?: string;
  /** Not even the last one is needed. */
  readonly passing?: boolean;
}

/** With more frames than this ahead of it, a connection is slow and gets only what it needs. */
export const SLOW = 64;

/** [estimated] Frames have up to 64 KiB, so their number alone would allow 256 MiB. */
const LARGEST_BYTES = 8 * 1024 * 1024;

/** The last frames, each with a number that never comes again. */
export class Ring {
  readonly #limit: number;
  readonly #frames = new Map<number, SharedFrame>();
  readonly #latest = new Map<string, number>();
  #bytes = 0;
  #end = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  /** Number of the oldest frame that is still here, and of the next one to come. */
  get oldest(): number { return this.#end - this.#frames.size; }
  get end(): number { return this.#end; }

  at(number: number): SharedFrame { return this.#frames.get(number)!; }
  isLatest(subject: string, number: number): boolean { return this.#latest.get(subject) === number; }

  push(frame: SharedFrame): void {
    if (frame.subject !== undefined) this.#latest.set(frame.subject, this.#end);
    this.#frames.set(this.#end++, frame);
    this.#bytes += frame.bytes.length;
    const late = this.#frames.get(this.#end - 1 - SLOW);
    if (late?.ends) this.#frames.set(this.#end - 1 - SLOW, { ...late, ends: undefined });
    while (this.#frames.size > this.#limit || (this.#bytes > LARGEST_BYTES && this.#frames.size > 1)) this.#drop(this.oldest);
  }

  #drop(number: number): void {
    const { bytes, subject } = this.at(number);
    this.#bytes -= bytes.length;
    if (subject !== undefined && this.isLatest(subject, number)) this.#latest.delete(subject);
    this.#frames.delete(number);
  }

  /** Nobody is live. Numbers go on. */
  clear(): void {
    this.#frames.clear();
    this.#latest.clear();
    this.#bytes = 0;
  }
}
