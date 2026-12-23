// SPDX-License-Identifier: AGPL-3.0-only

import { randomBytes } from "node:crypto";
import type { Host, LedgerIo } from "@keraia/kernel/core";
import type { Clock, Log, RandomBytes, Steps } from "./ports/index.ts";
import { SERVER_PROGRAM, hostOf } from "./start/host.ts";
import { type DurableSync, systemSync } from "./writer/sync.ts";

/**
 * Everything a test may put in place of the real thing without replacing a module. The shipped entry point always uses
 * `systemSeams()`: no flag and no environment variable leads here.
 */
export interface Seams {
  readonly clock: Clock;
  /** IDs of events and of whatever else gets a ULID. */
  readonly random: RandomBytes;
  /** Handles have a source of their own, so that the number of events does not shift them (AUDIT-01). */
  readonly handleRandom: RandomBytes;
  readonly sync: DurableSync;
  readonly io?: LedgerIo;
  /** Who holds the lock: this process on this machine. */
  readonly host?: Host;
  readonly steps: Steps;
  readonly log: Log;
}

const systemClock: Clock = {
  now: () => Date.now(),
  monotonic: () => performance.now(),
  after(ms, task) {
    const timer = setTimeout(task, ms);
    return () => clearTimeout(timer);
  },
  // Two, because the first one comes back before the loop has looked at timers and sockets [measured, Bun 1.4.4].
  turn: () => new Promise((resolve) => { setImmediate(() => { setImmediate(resolve); }); }),
};

/** One line of JSON per entry on standard error. For what comes before the log file of LIFE is open, and if it cannot be written (LIFE-10). */
const stderrLog: Log = {
  write: (level, code, facts) => { process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), level, code, ...facts })}\n`); },
};

const noSteps: Steps = { pass: () => {}, reach: () => Promise.resolve() };

export const systemSeams = (): Seams => ({ clock: systemClock, random: randomBytes, handleRandom: randomBytes, sync: systemSync(), host: hostOf(SERVER_PROGRAM), steps: noSteps, log: stderrLog });
