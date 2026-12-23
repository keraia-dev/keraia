// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Runtime, systemRuntime } from "./runtime.ts";

type Sync = Runtime["sync"];

/** A new name in a directory survives a power loss only after the directory itself is synced. */
export function syncDirectory(dir: string, sync: Sync = systemRuntime.sync): void {
  const fd = openSync(dir, "r");
  try {
    sync(fd);
  } finally {
    closeSync(fd);
  }
}

export function ensureDirectory(dir: string, sync?: Sync): void {
  const first = mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (first !== undefined) syncDirectory(dirname(first), sync);
}

/** Readers see the old file or the whole new one, before and after a crash. */
export function writeFileDurably(path: string, content: string | Uint8Array, sync: Sync = systemRuntime.sync): void {
  const temporary = join(dirname(path), `.tmp-${randomUUID()}`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, content);
      sync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, path);
  } catch (error) {
    discard(temporary);
    throw error;
  }
  syncDirectory(dirname(path), sync);
}

/**
 * Removes what an error has left. If that fails as well, the first error is the one that counts: after a failed write a
 * volume is often read-only, and a caller that hears only of that would go on after a sync that has failed.
 */
export function discard(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // See above.
  }
}
