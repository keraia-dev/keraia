// SPDX-License-Identifier: AGPL-3.0-only

// CLIENT. The library for programs of this repository that speak to a server, and the reference for others. Knows
// ../contract and nothing of the server, and starts no process: the launcher is given to it.

export { Client, type ClientLimits, type ClientOptions, type Launch, type LauncherLine, type Phase, connect } from "./client.ts";
export type { KnownLabel, View } from "./copies.ts";
export type { LiveWords } from "./fold.ts";
export { type Published, askHealth, publishedServer } from "./health.ts";
export { type KernelCommand, done, runKernelCommand } from "./kernel-command.ts";
export { ClientError, type Offer, type Problem } from "./problem.ts";
export type { Question } from "./questions.ts";
export { APPROVALS, type CommandInput, type OpenCommand, type Outcome } from "./sending.ts";
