// SPDX-License-Identifier: AGPL-3.0-only

/** Time as whoever runs this package measures it. The server gives its own, so that a test can let an hour pass. */
export interface Time {
  /** Wall clock, milliseconds since the epoch. Only for a date that a server names. */
  now(): number;
  /** Never goes back. */
  monotonic(): number;
  /** Runs `task` once after at least `ms`. Returns a function that cancels it. */
  after(ms: number, task: () => void): () => void;
  /** Resolves after what has already arrived was handed over. */
  turn(): Promise<void>;
}

export const systemTime: Time = {
  now: () => Date.now(),
  monotonic: () => performance.now(),
  after(ms, task) {
    const timer = setTimeout(task, ms);
    return () => clearTimeout(timer);
  },
  turn: () => new Promise((resolve) => { setImmediate(() => { setImmediate(resolve); }); }),
};
