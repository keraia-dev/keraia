// SPDX-License-Identifier: AGPL-3.0-only

// What a signature promises: the files of the signed build in out/ and the bundle. Nothing is built here. The signature is
// durable before this begins, so a crash at any point leaves a signed release, and the next start does the rest
// (RELEASE-09).

import { type ReleaseRecord, releasesState } from "@keraia/host";
import type { LedgerEvent, Ulid } from "@keraia/schema";
import type { Job, JobResult } from "../contract/index.ts";
import { type Core, type JobRequest, type Recovery, type State, bundleView } from "../ports/index.ts";

type Signed = LedgerEvent<"release.signed">;

/** The job of a signature has the ID of the signature, so that the answer to its key can name it at any time. */
export function finishRelease({ outputs, steps, bundles }: Pick<Core, "outputs" | "steps" | "bundles">, { id, data: { release, document, build } }: Signed): JobRequest<JobResult> {
  return {
    kind: "release_finish", equal: release, document, id,
    async run(job) {
      await steps.reach("finish.begin");
      job.progress("writing files", 0);
      const notWritten = (await outputs.write(build)).notWritten;
      await steps.reach("finish.written");
      const writer = bundles();
      job.progress("writing the bundle", 0);
      return { ...(writer && { bundle: await writer.release(release, job) }), notWritten };
    },
  };
}

/** The files are finished by BUILD at every start. What is left is a bundle that a signature has promised. */
export const finishOnStart = (core: Pick<Core, "outputs" | "steps" | "bundles" | "jobs">): Recovery => ({
  name: "releases", order: 90,
  closing() {},
  before(state) {
    if (core.bundles()) for (const { signed, bundle } of state.of(releasesState).releases.values()) if (signed && !bundle) core.jobs.start(finishRelease(core, signed));
    return Promise.resolve();
  },
});

/** For `getJob`: the job of a signature that this process has forgotten or never had. */
export function signatureJob(state: State, id: Ulid): Job | undefined {
  const record = [...state.of(releasesState).releases.values()].find(({ signed }) => signed?.id === id);
  // Which files were left alone nobody has written down, so that is not said.
  return record && { ...finishedJob(record), ...(record.bundle && { result: { bundle: bundleView(record.bundle) } }) };
}

/** For a job that this process has forgotten or never had. */
export const finishedJob = ({ signed, bundle }: ReleaseRecord): Job => ({
  job: signed!.id, kind: "release_finish", state: bundle ? "succeeded" : "interrupted", revision: 1, document: signed!.data.document,
  createdAt: signed!.ts, startedAt: signed!.ts, ...(bundle && { endedAt: bundle.ts }), cancelRequested: false,
});
