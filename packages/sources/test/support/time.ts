// SPDX-License-Identifier: AGPL-3.0-only

/** Seconds of processor time: the clock on the wall also counts what other programs do. */
export function secondsOf(run: () => unknown): number {
  const start = process.cpuUsage();
  run();
  return process.cpuUsage(start).user / 1e6;
}
