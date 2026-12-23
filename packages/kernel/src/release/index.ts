// SPDX-License-Identifier: AGPL-3.0-only

/** What stands in the way of a release, and the figures that a person signs. Whoever verifies a bundle computes the same again. */
export { type ReleaseInput, auditResult, drawSample, isAcceptable, nextSample, releaseObligations, releaseStatement, unsandboxedSessions, unsandboxedSources } from "./release.ts";
export { type CatchRate, MOST_PROBES, catchRate, clopperPearson, residualError } from "./statistics.ts";
