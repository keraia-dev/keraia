// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from "node:crypto";
import type { Clock, Log, RandomBytes } from "../../src/ports/index.ts";
import type { Seams } from "../../src/seams.ts";
import { SERVER_PROGRAM, hostOf } from "../../src/start/host.ts";
import type { DurableSync } from "../../src/writer/sync.ts";
import { partialWrites } from "./partial.ts";
import { StepControl } from "./steps.ts";

/** Stands still until a test moves it. Timers run inside `advance`, in the order of their time. */
export class ManualClock implements Clock {
  #wall: number;
  #monotonic = 0;
  #timers: { at: number; task: () => void }[] = [];

  constructor(start = Date.UTC(2026, 11, 3, 10, 0, 0)) {
    this.#wall = start;
  }

  now(): number { return this.#wall; }
  monotonic(): number { return this.#monotonic; }

  after(ms: number, task: () => void): () => void {
    const timer = { at: this.#monotonic + ms, task };
    this.#timers.push(timer);
    return () => { this.#timers = this.#timers.filter((other) => other !== timer); };
  }

  /** Time passes on both clocks. */
  advance(ms: number): void {
    const end = this.#monotonic + ms;
    for (;;) {
      const [next] = this.#timers.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at);
      if (!next) break;
      this.#timers = this.#timers.filter((timer) => timer !== next);
      this.#move(Math.max(next.at, this.#monotonic));
      next.task();
    }
    this.#move(end);
  }

  /** The process is blocked, or the machine sleeps: time passes and nothing runs. What was due runs late, in the next `advance`. */
  stall(ms: number): void { this.#move(this.#monotonic + ms); }

  /** Real, so that work cut into slices goes on although the time of the test stands still. */
  turn(): Promise<void> { return new Promise((resolve) => { setImmediate(() => { setImmediate(resolve); }); }); }

  /** Somebody sets the wall clock; no time passes. */
  jump(ms: number): void { this.#wall += ms; }

  #move(to: number): void {
    this.#wall += to - this.#monotonic;
    this.#monotonic = to;
  }
}

/** The same bytes for the same seed. */
export function seededRandom(seed: string): RandomBytes {
  let count = 0;
  return (size) => {
    const blocks = Array.from({ length: Math.ceil(size / 32) }, () => createHash("sha256").update(`${seed}:${count++}`).digest());
    return new Uint8Array(Buffer.concat(blocks).subarray(0, size));
  };
}

/** Counts syncs and lets the next one fail. Nothing reaches the drive: what a power cut leaves is for FakeDisk (WRITER). */
export class SyncControl implements DurableSync {
  readonly durability = "device";
  count = 0;
  #failure: Error | undefined;

  readonly sync = (): void => {
    this.count++;
    const failure = this.#failure;
    this.#failure = undefined;
    if (failure) throw failure;
  };

  failNext(error: Error = Object.assign(new Error("injected"), { code: "EIO" })): void { this.#failure = error; }
}

export interface LogEntry { level: string; code: string; facts: Readonly<Record<string, unknown>> }

export interface TestSeams extends Seams {
  readonly clock: ManualClock;
  readonly sync: SyncControl;
  readonly steps: StepControl;
  readonly log: Log & { readonly entries: LogEntry[] };
}

export function testSeams(seed = "keraia"): TestSeams {
  const entries: LogEntry[] = [];
  const steps = new StepControl();
  return {
    steps, io: partialWrites(steps), host: hostOf(SERVER_PROGRAM),
    clock: new ManualClock(), random: seededRandom(`${seed}:events`), handleRandom: seededRandom(`${seed}:handles`), sync: new SyncControl(),
    log: { entries, write: (level, code, facts = {}) => { entries.push({ level, code, facts }); } },
  };
}
