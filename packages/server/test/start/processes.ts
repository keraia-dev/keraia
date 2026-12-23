// SPDX-License-Identifier: AGPL-3.0-only

import { join } from "node:path";

export const MAIN_COMMAND = [process.execPath, join(import.meta.dirname, "../../src/main.ts")] as const;

/** Looks again until it is so. Fails after a while and says what it was waiting for. */
export async function eventually(what: string, holds: () => boolean): Promise<void> {
  for (const end = performance.now() + 30_000; !holds(); await new Promise((resolve) => { setTimeout(resolve, 10); })) if (performance.now() > end) throw new Error(`not in time: ${what}`);
}
