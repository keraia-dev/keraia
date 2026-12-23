// SPDX-License-Identifier: AGPL-3.0-only

import { randomBytes } from "node:crypto";
import { fsyncSync } from "node:fs";
import type { Host } from "./host.ts";

/** What the kernel gets from outside. Everything that needs it takes it as an argument. */
export interface Runtime {
  /** Milliseconds since the Unix epoch. */
  now(): number;
  /** Cryptographically secure random bytes: handles must not be guessable. */
  random(size: number): Uint8Array;
  /**
   * Returns once the data of an open file or directory would survive a power loss, and throws if it cannot
   * promise that. `fsyncSync` does so on Linux and in Node, but not in Bun on macOS: there the caller has to
   * pass a function that uses F_FULLFSYNC (LAWS.md, "What these laws do not cover").
   */
  sync(fd: number): void;
  /** Who this process is, for the lock of a ledger; by default `systemHost()`. */
  readonly host?: Host;
  /** Hears of the named steps of a takeover (lock.ts), so that tests can interrupt it. */
  readonly step?: (name: string) => void;
}

export const systemRuntime: Runtime = { now: () => Date.now(), random: (size) => randomBytes(size), sync: (fd) => fsyncSync(fd) };

export const timestamp = (runtime: Pick<Runtime, "now">): string => new Date(runtime.now()).toISOString();
