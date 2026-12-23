// SPDX-License-Identifier: AGPL-3.0-only

import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

/** The folder as it is at this moment, as a process that is killed now would leave it. */
export function copyOf(root: string): string {
  const folder = mkdtempSync(join(tmpdir(), "krr-"));
  after(() => { rmSync(folder, { recursive: true, force: true }); });
  cpSync(root, folder, { recursive: true, filter: (path) => !path.endsWith(".sock") });
  buryOwner(folder);
  return folder;
}

/**
 * Gives a copied lock an owner of before the last start of this computer. The one in it is this process, which lives on,
 * and a copy is told from its original by the number of the file, which ext4 gives to the next file as soon as it is free.
 */
export function buryOwner(root: string): void {
  const lock = join(root, ".keraia/ledger/ledger.lock");
  if (existsSync(lock)) writeFileSync(lock, JSON.stringify({ ...JSON.parse(readFileSync(lock, "utf8")), boot: "an earlier start" }));
}
