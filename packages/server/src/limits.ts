// SPDX-License-Identifier: AGPL-3.0-only

// Every number the contract promises, and those of the edge-case catalogue that several modules need. Nothing reads
// this constant except app.ts: modules get `limits` as an argument, so a test can lower one of them. A limit of one
// module alone stays in that module.

import type { Capabilities } from "./contract/index.ts";

const KIB = 1024;
const MIB = 1024 * KIB;
const GIB = 1024 * MIB;

/** What `getCapabilities` tells clients. */
const PUBLISHED = {
  requestBodyBytes: MIB,
  inputTextBytes: 256 * KIB,
  bibliographyBytes: 4 * MIB,
  pageSize: 100,
  pageSizeMax: 500,
  decisionsPerRequest: 200,
  streams: 32,
  jobsRunning: 2,
  jobsQueued: 32,
  sessionsRunning: 4,
  pendingInputs: 32,
  frameBytes: 64 * KIB,
  heartbeatMs: 15_000,
} satisfies Capabilities["limits"];

export const LIMITS = {
  published: PUBLISHED,

  // README 8.1 and 8.2, requests
  requests: 64,
  /** On top of `requests`, for operations marked `x-keraia-reserved`. */
  reservedRequests: 8,
  queryMs: 10_000,
  /** server.md 2.3. */
  bodyMs: 20_000,
  /** [estimated] More than any bibliography. So much of a body that is too large is still read, or the refusal would not arrive. */
  refusedBodyBytes: 64 * MIB,
  commandEvents: 4_096,
  commandBytes: 4 * MIB,
  /** A repeated key waits this long for the first request with it. */
  repeatWaitMs: 5_000,
  ledgerPageBytes: 4 * MIB,
  itemTextBytes: 64 * KIB,
  /** README 3.2: longer socket paths work in Bun and Node only. */
  socketPathBytes: 103,

  // server.md 2.3 and 4, stream
  replays: 4,
  bufferedFrames: 4_096,
  deltaMs: 50,
  deltaBytes: 4 * KIB,
  affectedClaims: 200,
  stalledConnectionMs: 60_000,

  // server.md 2.3 and README 8.2, work
  finishedJobs: 200,
  stopMs: 10_000,
  /** After the process groups were killed. */
  stopAfterKillMs: 1_000,
  providerWaitMs: 300_000,
  /** `listServices`, for all model servers on this computer together. */
  localServicesMs: 2_000,
  /** `askService`. */
  askServiceMs: 15_000,

  // README 8.2, clients
  helloMs: 10_000,
  /** A stream that is silent for this many heartbeats is dead. */
  silentHeartbeats: 3,
  reconnectMs: 250,
  reconnectMaxMs: 5_000,
  /** For a server that said `restarting`. */
  restartMs: 30_000,
  answerMs: 20_000,
  /** With the same key, after an answer that asks to wait. */
  attempts: 5,

  // server.md 2.3, launcher
  startStallMs: 30_000,

  // Catalogue: HTTP-09, READ-11, STREAM-10, LIFE-12, START-02, WRITER-09, WRITER-16
  jsonDepth: 32,
  heavyReads: 4,
  heavyReadsWaiting: 16,
  replayBatchBytes: 64 * KIB,
  sliceEvents: 500,
  diskLowBytes: 2 * GIB,
  diskFullBytes: 512 * MIB,
  lineBytes: 4 * MIB,
  fragmentsPerSnapshot: 10_000,
  linesPerSection: 200,

  // README 8.1: after so many calls of the generator a person has to look
  sessionSteps: 200,
};
export type Limits = Readonly<typeof LIMITS>;
