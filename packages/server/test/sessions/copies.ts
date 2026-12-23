// SPDX-License-Identifier: AGPL-3.0-only

import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

/** The folder as it is at this moment, as a process that is killed now would leave it. */
export function copyOf(root: string): string {
  const folder = mkdtempSync(join(tmpdir(), "krr-"));
  after(() => { rmSync(folder, { recursive: true, force: true }); });
  cpSync(root, folder, { recursive: true, filter: (path) => !path.endsWith(".sock") });
  return folder;
}
