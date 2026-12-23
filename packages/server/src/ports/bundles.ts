// SPDX-License-Identifier: AGPL-3.0-only

import type { JobContext } from "@keraia/host";
import type { LedgerEvent, Ulid } from "@keraia/schema";
import type { Bundle } from "../contract/index.ts";
import { cursorOf } from "./cursor.ts";

/** BUNDLE, for RELEASE. A signature promises a bundle, and the job behind it needs somebody who writes one. */
export interface Bundles {
  /**
   * Writes the bundle of a signed release to `bundles/`, from the stored build and as it was signed, and records
   * `bundle.exported`; if the release has one already, it is that one. Part of the running job, whose signal ends the work
   * between two steps. May be repeated until it succeeds: a rejection leaves no file under the final name.
   */
  release(release: Ulid, job: JobContext): Promise<Bundle>;
}

/** A bundle as an answer and the result of a job name it. */
export const bundleView = ({ ts, data: { file, sha256, bytes, format, profile, document, release, head } }: LedgerEvent<"bundle.exported">): Bundle => ({
  file, sha256, bytes, format, profile, ...(document !== undefined && { document }), ...(release && { release }), head: cursorOf(head), at: ts,
});
