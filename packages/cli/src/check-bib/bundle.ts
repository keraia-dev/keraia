// SPDX-License-Identifier: AGPL-3.0-only

import { rmSync, statfsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { planBundle, publishBundle, writeBundle } from "@keraia/audit/bundle";
import { verifyBundle, verifyText } from "@keraia/audit/verify";
import type { ProjectPaths } from "@keraia/kernel/project";
import type { CheckBibReport, LedgerEvent } from "@keraia/schema";

/** The exporter and the verifier of Keraia. Tests put others in their place. */
export const BUNDLING = { planBundle, writeBundle, publishBundle, verifyBundle, verifyText };
export type Bundling = typeof BUNDLING;

/**
 * Exports the ledger of a check: written next to its place, verified as anybody else would verify it, and only then
 * given its name. A bundle that does not pass is not published. The export is not recorded, because the ledger of a
 * check is closed: a verifier reports events behind its end.
 */
export async function bundleCheck({ planBundle, writeBundle, verifyBundle, verifyText, publishBundle }: Bundling, { ledger, blobs }: ProjectPaths, last: LedgerEvent, to: string, signal: AbortSignal): Promise<Omit<NonNullable<CheckBibReport["bundle"]>, "path">> {
  const plan = await planBundle({ events: join(ledger, "events.jsonl"), blobs, head: { seq: last.seq, hash: last.hash } }, {}, { signal });
  const { bavail, bsize } = statfsSync(dirname(to));
  if (plan.bytes > bavail * bsize) throw new Error(`the bundle needs ${plan.bytes} bytes, and only ${bavail * bsize} are free`);
  const temporary = join(dirname(to), `.${basename(to)}.${process.pid}.tmp`);
  try {
    const { sha256 } = await writeBundle(plan, temporary, { signal });
    const answer = await verifyBundle(temporary, { signal });
    if (answer.exit !== 0 && answer.exit !== 2) throw new Error(`the bundle does not pass its own verification and was not published\n${verifyText(answer)}`);
    publishBundle(temporary, to);
    return { sha256, digest: plan.digest };
  } finally {
    rmSync(temporary, { force: true });
  }
}
