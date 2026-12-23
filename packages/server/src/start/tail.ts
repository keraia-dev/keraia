// SPDX-License-Identifier: AGPL-3.0-only

import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { reading } from "@keraia/kernel/core";
import type { LedgerPosition, Ulid } from "@keraia/schema";

/** An event and the byte behind its line, so that it is found again without reading the file. */
export interface Mark extends LedgerPosition { readonly end: number }

const LF = 0x0a;
const PIECE = 64 * 1024;

/**
 * A look at a ledger that nobody has checked and that this process does not own: enough to compare it with what was
 * remembered. Whether a line is true is found out by the check of the whole ledger, later and before anything is used.
 */
export class LedgerTail {
  readonly bytes: number;
  /** The last event of the last complete command, or `undefined` if the file has no such line. */
  readonly last: Mark | undefined;
  readonly #path: string;
  readonly #fd: number;

  private constructor(path: string, fd: number) {
    this.#path = path;
    this.#fd = fd;
    this.bytes = fstatSync(fd).size;
    this.last = this.#lastWhole();
  }

  static read<T>(path: string, look: (tail: LedgerTail) => T): T {
    const fd = openSync(path, "r");
    try {
      return look(new LedgerTail(path, fd));
    } finally {
      closeSync(fd);
    }
  }

  /** ID of event 0, which is the ID of the project. */
  get project(): Ulid | undefined {
    const end = this.#read(0, PIECE).indexOf(LF) + 1;
    const { id } = end > 0 ? (parse(this.#read(0, end)) ?? {}) : {};
    return typeof id === "string" ? id : undefined;
  }

  /** Whether the ledger has this event at this place. The hash covers everything before it. */
  has({ seq, hash, end }: Mark): boolean {
    const there = end <= this.bytes ? this.#lineBefore(end) : undefined;
    return there?.event?.["seq"] === seq && there.event["hash"] === hash;
  }

  #lastWhole(): Mark | undefined {
    let end = this.bytes;
    // What is behind the last LF is the beginning of a line.
    for (let from = end, found = false; !found && from > 0;) {
      const start = Math.max(0, from - PIECE);
      const at = this.#read(start, from - start).lastIndexOf(LF);
      found = at >= 0;
      from = start;
      end = found ? start + at + 1 : 0;
    }
    let line = this.#lineBefore(end);
    const { index = 0, count = 1 } = (line?.event?.["command"] ?? {}) as { index?: number; count?: number };
    if (index < count - 1) for (let events = 0; line && events <= index; events++) [end, line] = [line.start, this.#lineBefore(line.start)];
    const { seq, hash } = line?.event ?? {};
    return typeof seq === "number" && Number.isSafeInteger(seq) && typeof hash === "string" ? { seq, hash: hash as Mark["hash"], end } : undefined;
  }

  #lineBefore(end: number): { start: number; event: Record<string, unknown> | undefined } | undefined {
    if (end <= 0) return undefined;
    for (let length = PIECE;; length *= 2) {
      const from = Math.max(0, end - length);
      const piece = this.#read(from, end - from);
      if (piece.at(-1) !== LF) return undefined;
      const at = piece.lastIndexOf(LF, -2);
      if (at >= 0 || from === 0) return { start: from + at + 1, event: parse(piece.subarray(at + 1)) };
    }
  }

  #read(from: number, length: number): Buffer {
    const bytes = Buffer.alloc(length);
    let done = 0;
    reading(this.#path, () => {
      for (let count = -1; count !== 0 && done < length; done += count) count = readSync(this.#fd, bytes, done, length - done, from + done);
    });
    return bytes.subarray(0, done);
  }
}

function parse(line: Uint8Array): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(line));
    return typeof value === "object" && value !== null ? value as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}
