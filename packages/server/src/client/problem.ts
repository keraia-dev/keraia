// SPDX-License-Identifier: AGPL-3.0-only

import type { Error as ErrorBody } from "../contract/index.ts";

/** An error as the server has sent it. */
export type ApiError = ErrorBody["error"];

/** A command that solves a problem. To be run only after a person has seen it and said yes (README 3.1). */
export interface Offer {
  readonly run: readonly string[];
  readonly effect: string;
  readonly isLauncher: boolean;
}

/** Why something did not happen: what the server or the launcher has said, or a reason of the client itself. */
export interface Problem {
  readonly code: string;
  /** For a person. */
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>> | ApiError["details"];
  readonly offer?: Offer;
}

export class ClientError extends Error {
  override readonly name = "ClientError";
  readonly problem: Problem;
  constructor(problem: Problem) {
    super(problem.message);
    this.problem = problem;
  }
  get code(): string { return this.problem.code; }
}
