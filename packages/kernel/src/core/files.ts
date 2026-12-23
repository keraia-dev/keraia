// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Runtime, systemRuntime } from "./runtime.ts";

type Sync = Runtime["sync"];

/** Syncs what others have written to a file, or the names in a directory. */
export function syncFile(path: string, sync: Sync = systemRuntime.sync): void {
  const fd = openSync(path, "r");
  try {
    sync(fd);
  } finally {
    closeSync(fd);
  }
}

/** A new name in a directory survives a power loss only after the directory itself is synced. */
export const syncDirectory = (dir: string, sync?: Sync): void => syncFile(dir, sync);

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
    rmSync(temporary, { force: true });
    throw error;
  }
  syncDirectory(dirname(path), sync);
}
