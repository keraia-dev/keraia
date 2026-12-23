// SPDX-License-Identifier: AGPL-3.0-only
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import type { Runtime } from "../../src/core/index.ts";
import { Random } from "./random.ts";

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "keraia-test-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Time advances by one second per reading and randomness is seeded, so two runs give the same bytes. Nothing is synced: no test cuts the power. */
export function fakeRuntime(seed = 1, start = Date.UTC(2026, 11, 3, 10, 0, 0)): Runtime {
  const random = new Random(seed);
  let time = start - 1000;
  return { now: () => (time += 1000), random: (size) => random.bytes(size), sync: () => {} };
}
