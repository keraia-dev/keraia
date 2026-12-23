// SPDX-License-Identifier: AGPL-3.0-only

// Loaded before the shipped entry point with `bun --preload`, so what runs is src/main.ts and nothing else. SIGUSR1 then
// causes the fault that the file `fault` in the project folder names.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export const CANARY = "canary-7f3a";

const FAULTS: Record<string, () => void> = {
  timer: () => { setTimeout(() => { throw new Error(CANARY); }, 0); },
  rejection: () => { void Promise.reject(new Error(CANARY)); },
  block: () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3_000); },
};

if (process.argv[1]?.endsWith("main.ts")) process.on("SIGUSR1", () => FAULTS[readFileSync(join(process.argv[2]!, "fault"), "utf8")]!());
