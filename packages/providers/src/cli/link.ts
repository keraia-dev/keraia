// SPDX-License-Identifier: AGPL-3.0-only

// What the core (./conversation.ts) and the client of one vendor have to agree on. A link is one session of such a client:
// it sends one request for each release, and nothing in between. Whether it may go on, and with what, the core decides.

import type { NativeTool } from "../lower.ts";
import type { RawEvent } from "../stream.ts";
import type { Effort, ToolResult } from "../types.ts";

/** What stays the same for as long as a client session lives. */
export interface Opening {
  readonly model: string;
  readonly system: string;
  readonly tools: readonly NativeTool[];
  readonly effort?: Effort;
  readonly maxOutput: number;
}

/** What lets the client send its next request: a result for every call of its last answer, or the next message. */
export type Release = { readonly results: readonly ToolResult[] } | { readonly text: string };

/** One session of a vendor's client. */
export interface AgentLink {
  /** Lets it send one request and yields the answer with one `stop` at the end. Throws `Failure` for everything else. */
  next(release: Release, signal: AbortSignal, alive: () => void): AsyncIterable<RawEvent>;
  /** False as soon as it has done anything that was not released, or has ended. Then it is closed and never used again. */
  readonly isUsable: boolean;
  /** Requests nobody released that it has sent since its last `stop`. The core books them with the next answer of the conversation. */
  readonly unasked?: number;
  close(): Promise<void>;
}

export type OpenLink = (opening: Opening, signal: AbortSignal) => Promise<AgentLink>;
