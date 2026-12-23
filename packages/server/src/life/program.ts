// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { join } from "node:path";

const MANIFEST = join(import.meta.dirname, "../../package.json");

/** The version of the program as it is on the disk now. The one that runs stays what it was at the start (LIFE-07). */
export function installedVersion(): string | undefined {
  try {
    return (JSON.parse(readFileSync(MANIFEST, "utf8")) as { version?: string }).version;
  } catch {
    // An update is under way, or the program was removed.
    return undefined;
  }
}
