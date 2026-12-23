// SPDX-License-Identifier: AGPL-3.0-only

// One gate in front of each account at a provider. All roles share its limit, so they share its bad news as well: the
// first "too many requests" stops everybody, not only the call that heard it (MODEL-05).

import type { Role } from "@keraia/schema";
import type { Clock } from "../ports.ts";

/** Requests at the same time, when nobody complains. */
export const CONCURRENCY = 4;
/** Answers in a row after which one more request may run at the same time. */
const RECOVERY = 10;
/** Pauses without a time from the provider: doubling, up to a minute. */
const BASE_MS = 1_000;
const MAX_MS = 60_000;

const RANK: Readonly<Record<Role, number>> = { generator: 0, colleague: 1, extractor: 2, checker: 3, auditor: 4 };

/** The right to send one request. */
export interface Slot {
  /** The request is over. Counts once. Only an answer shows that the provider takes requests again. */
  leave(how: "answered" | "failed"): void;
  leave(how: "throttled", retryAfterMs: number | undefined): void;
}

/** `closed`: the provider asks for a pause that is longer than anybody waits, and this many milliseconds are left. */
export type Entry = { slot: Slot } | { closed: number } | "cancelled";

/** Why somebody waits: for a request of others to end, or until a time of the monotonic clock. */
export type Obstacle = "slot" | { until: number };

interface Visitor {
  role: Role;
  told: Obstacle | undefined;
  waiting(on: Obstacle): void;
  admit(entry: Entry): void;
}

export interface GateDeps {
  readonly clock: Clock;
  /** Between 0 and 1. */
  readonly random: () => number;
  /** The longest pause that is waited for. */
  readonly longestPauseMs: number;
  /** The time until which nothing is sent, or `null` when requests go again. */
  readonly onPause: (until: number | null) => void;
}

export class Gate {
  readonly #deps: GateDeps;
  readonly #queue: Visitor[] = [];
  #running = 0;
  #limit = CONCURRENCY;
  /** Counts how often the limit was lowered: requests that were on their way before do not lower it once more. */
  #lowered = 0;
  #answers = 0;
  #refusals = 0;
  /** Nothing is sent before this time. */
  #opens = Number.NEGATIVE_INFINITY;
  #isClosed = false;
  #cancel: (() => void) | undefined;

  constructor(deps: GateDeps) { this.#deps = deps; }

  /** Resolves when a request may be sent. `waiting` hears why it may not yet, each time the reason changes. */
  enter(role: Role, signal: AbortSignal, waiting: (on: Obstacle) => void): Promise<Entry> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve("cancelled");
      const visitor: Visitor = {
        role, waiting, told: undefined,
        admit(entry) {
          signal.removeEventListener("abort", cancelled);
          resolve(entry);
        },
      };
      const cancelled = () => {
        this.#queue.splice(this.#queue.indexOf(visitor), 1);
        resolve("cancelled");
      };
      signal.addEventListener("abort", cancelled, { once: true });
      // Behind all of the same rank, before all of a lower one.
      const at = this.#queue.findIndex((other) => RANK[other.role] > RANK[role]);
      this.#queue.splice(at === -1 ? this.#queue.length : at, 0, visitor);
      this.#go();
    });
  }

  #go(): void {
    const { clock } = this.#deps;
    if (this.#isClosed) {
      const left = this.#opens - clock.monotonic();
      if (left <= 0) this.#reopen();
      // A generator is called because a person has asked for it, so it may try. A row of checks would only knock in vain,
      // and behind a colleague the writer waits: it hears at once that nobody answers and goes on without.
      else for (const visitor of this.#queue.filter(({ role }) => role !== "generator")) this.#take(visitor).admit({ closed: left });
    }
    const paused = !this.#isClosed && this.#opens > clock.monotonic();
    while (!paused && this.#running < this.#limit && this.#queue.length > 0) this.#take(this.#queue[0]!).admit({ slot: this.#slot() });
    const obstacle: Obstacle = paused ? { until: this.#opens } : "slot";
    for (const visitor of [...this.#queue]) {
      const { told } = visitor;
      if (told === obstacle || (typeof told === "object" && typeof obstacle === "object" && told.until === obstacle.until)) continue;
      visitor.told = obstacle;
      visitor.waiting(obstacle);
    }
  }

  #take(visitor: Visitor): Visitor {
    this.#queue.splice(this.#queue.indexOf(visitor), 1);
    return visitor;
  }

  #slot(): Slot {
    const lowered = this.#lowered;
    let held = true;
    this.#running += 1;
    return {
      leave: (how: "answered" | "failed" | "throttled", retryAfterMs?: number) => {
        if (!held) return;
        held = false;
        this.#running -= 1;
        if (how === "throttled") this.#pause(lowered === this.#lowered, retryAfterMs);
        else if (how === "answered") this.#answered();
        this.#go();
      },
    };
  }

  #answered(): void {
    this.#refusals = 0;
    if (this.#isClosed) this.#reopen();
    this.#answers += 1;
    if (this.#answers < RECOVERY || this.#limit === CONCURRENCY) return;
    this.#answers = 0;
    this.#limit += 1;
  }

  #pause(isNews: boolean, retryAfterMs: number | undefined): void {
    const { clock, random, longestPauseMs } = this.#deps;
    this.#answers = 0;
    if (isNews) {
      this.#limit = Math.max(1, Math.floor(this.#limit / 2));
      this.#lowered += 1;
      this.#refusals += 1;
    }
    const doubling = Math.min(MAX_MS, BASE_MS * 2 ** (this.#refusals - 1));
    const pause = retryAfterMs === undefined || retryAfterMs === 0 ? doubling * (0.5 + random() / 2) : retryAfterMs;
    this.#opens = Math.max(this.#opens, clock.monotonic() + pause);
    this.#isClosed = this.#opens - clock.monotonic() > longestPauseMs;
    this.#arm();
  }

  /** The pause has an end also when nobody waits for it: clients see it. */
  #arm(): void {
    const { clock, onPause } = this.#deps;
    this.#cancel?.();
    onPause(this.#opens);
    const look = () => {
      const left = this.#opens - clock.monotonic();
      // Not longer than a timer can wait: a provider may name a day in the next century.
      if (left > 0) return void (this.#cancel = clock.after(Math.min(left, 2 ** 30), look));
      this.#reopen();
      this.#go();
    };
    look();
  }

  #reopen(): void {
    this.#cancel?.();
    this.#cancel = undefined;
    this.#isClosed = false;
    this.#opens = Number.NEGATIVE_INFINITY;
    this.#deps.onPause(null);
  }

  /** No timer is left behind. */
  dispose(): void { this.#cancel?.(); }
}
