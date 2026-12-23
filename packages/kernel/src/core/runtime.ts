// SPDX-License-Identifier: AGPL-3.0-only

import { randomBytes } from "node:crypto";

/** The two things the kernel cannot compute. Everything that needs them takes them as an argument. */
export interface Runtime {
  /** Milliseconds since the Unix epoch. */
  now(): number;
  /** Cryptographically secure random bytes: handles must not be guessable. */
  random(size: number): Uint8Array;
}

export const systemRuntime: Runtime = { now: () => Date.now(), random: (size) => randomBytes(size) };

export const timestamp = (runtime: Pick<Runtime, "now">): string => new Date(runtime.now()).toISOString();
