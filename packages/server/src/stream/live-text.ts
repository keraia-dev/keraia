// SPDX-License-Identifier: AGPL-3.0-only

// The text of the model calls in progress. The server keeps the whole text of each attempt and every connection keeps
// how far it has read, so nobody can get a part twice, or join two texts, or begin in the middle of a sentence.

import type { Ulid } from "@keraia/schema";
import type { DisplayText, LiveText } from "../contract/index.ts";
import type { Clock } from "../ports/index.ts";
import { displayText } from "../text.ts";
import { encodeFrame } from "./encode.ts";
import { attemptKey } from "./facts.ts";
import { workText } from "./texts.ts";

/** Code units in one frame. A unit of clean text takes at most 3 bytes. */
const LARGEST = 16 * 1024;
/** Under load frames of live text come this many times more rarely. */
const RARER = 10;
const TEXT_BYTES = 48 * 1024;

/** A place in a text, in UTF-16 units for cutting and in code points for clients. */
export interface Place { readonly units: number; readonly points: number }
export const BEGINNING: Place = { units: 0, points: 0 };

/** What may turn out to be half of a pair, or the first bracket of `verified [D]`. */
const UNDECIDED = /(?:[\ud800-\udbff]|\[[DMH]?)$/iu;

/** The end of a clean text by which the next piece is judged. Any number of spaces between word and bracket counts as one. */
function contextOf(text: string): string {
  let end = text.length;
  while (text[end - 1] === " ") end--;
  return text.slice(Math.max(0, end - 24), end) + (end < text.length ? " " : "");
}

export class AttemptText {
  readonly session: Ulid;
  readonly call: Ulid;
  readonly attempt: number;
  /** The last event of the ledger when the text began. A client that does not have it yet does not know the call. */
  readonly after: number;
  #text = "";
  #held = "";
  #context = "";
  /** What connections may send. */
  #released = 0;
  #last: { from: number; to: number; bytes: Uint8Array; next: Place } | undefined;

  constructor(of: { session: Ulid; call: Ulid; attempt: number }, after: number) {
    ({ session: this.session, call: this.call, attempt: this.attempt } = of);
    this.after = after;
  }

  get waiting(): number { return this.#text.length - this.#released; }

  /** Cleans a piece as if it stood in the whole text. */
  add(piece: string): void {
    const raw = this.#held + piece;
    const undecided = UNDECIDED.exec(raw)?.index ?? raw.length;
    this.#held = raw.slice(undecided);
    this.#take(raw.slice(0, undecided));
  }

  #take(raw: string): void {
    if (raw === "") return;
    const clean = displayText(this.#context + raw).slice(this.#context.length);
    this.#text += clean;
    this.#context = contextOf(this.#context + clean);
  }

  release(): void { this.#released = this.#text.length; }

  /** Nothing more comes; what was undecided is decided. */
  end(): void {
    this.#take(this.#held);
    this.#held = "";
    this.release();
  }

  /** What follows after `from`, as one frame that all connections at this place share. */
  frameAfter(from: Place): { bytes: Uint8Array; next: Place } | undefined {
    if (from.units >= this.#released) return undefined;
    let to = Math.min(this.#released, from.units + LARGEST);
    if (/[\ud800-\udbff]/.test(this.#text[to - 1]!)) to--;
    if (this.#last?.from !== from.units || this.#last.to !== to) {
      const text = this.#text.slice(from.units, to) as DisplayText;
      let points = from.points;
      for (const _ of text) points++;
      const { session, call, attempt } = this;
      const bytes = encodeFrame({ event: "delta", data: { session, call, attempt, offset: from.points, text, channel: "work", verified: false } });
      this.#last = { from: from.units, to, bytes, next: { units: to, points } };
    }
    return this.#last;
  }

  /** How much of it a connection at `from` has not read. */
  left(from: Place): number { return this.#released - from.units; }

  get view(): LiveText {
    const content = workText(this.#text.slice(0, this.#released), TEXT_BYTES);
    return { call: this.call, attempt: this.attempt, length: [...content.text].length, content };
  }
}

export interface LiveTextDeps {
  readonly clock: Clock;
  readonly deltaMs: number;
  readonly deltaBytes: number;
  /** Whether live frames have to give way now. */
  readonly yields: () => boolean;
  /** The session of an attempt of the generator that has begun and not ended, and the head of the ledger. */
  readonly opened: (key: string) => { session: Ulid; head: number } | undefined;
  /** There is something new to read. */
  readonly released: () => void;
}

/** All attempts in progress. Pieces are joined for a while, and never across calls, attempts or sessions. */
export class LiveTexts {
  readonly #deps: LiveTextDeps;
  readonly #texts = new Map<string, AttemptText>();
  readonly #timers = new Map<AttemptText, () => void>();

  constructor(deps: LiveTextDeps) {
    this.#deps = deps;
  }

  [Symbol.iterator](): Iterator<AttemptText> { return this.#texts.values(); }

  add(part: { session: Ulid; call: Ulid; attempt: number; text: string }): void {
    if (part.text === "") return;
    const key = attemptKey(part);
    let text = this.#texts.get(key);
    if (!text) {
      const opened = this.#deps.opened(key);
      // Not of the generator, or on its way when the attempt ended.
      if (!opened || opened.session !== part.session) return;
      this.#texts.set(key, (text = new AttemptText(part, opened.head)));
    }
    text.add(part.text);
    const { clock, deltaMs, deltaBytes, yields } = this.#deps;
    const rarer = yields() ? RARER : 1;
    if (text.waiting >= deltaBytes * rarer) this.#release(text);
    else if (!this.#timers.has(text)) this.#timers.set(text, clock.after(deltaMs * rarer, () => this.#release(text)));
  }

  /** The attempt has ended. Returns its text for those who have read a part of it. */
  end(attempt: { call: Ulid; attempt: number }): AttemptText | undefined {
    const key = attemptKey(attempt);
    const text = this.#texts.get(key);
    if (!text) return undefined;
    this.#texts.delete(key);
    this.#stop(text);
    text.end();
    return text;
  }

  #release(text: AttemptText): void {
    this.#stop(text);
    text.release();
    this.#deps.released();
  }

  #stop(text: AttemptText): void {
    this.#timers.get(text)?.();
    this.#timers.delete(text);
  }
}
