// SPDX-License-Identifier: AGPL-3.0-only

// D-ORIGIN: what the agent has made never becomes a source (spec 5.5). A file is refused if its content was in `work/`
// at any time after the agent could write there. One that no list has seen may have been moved out of `work/` while a
// command ran, so the time of its last change counts as well: `ctime`, which nobody can set back. Such a file is not
// refused for good; a copy made while no command runs has a time that says something.

import { type BlobRef, EVENT_TYPES, type LedgerEvent, type Sha256, type WorkManifest } from "@keraia/schema";
import { type Projection, sha256 } from "../core/index.ts";
import type { OfferedFile } from "./folder.ts";

/** Clocks of file systems are coarse: up to 10 ms on Linux, 2 s on volumes for exchange. */
const COARSE_MS = 2_000;

/** Stored bytes that show contents of files in `work/`, and from when on the agent can have made what they show first. */
interface Trace {
  blob: BlobRef;
  kind: "manifest" | "file";
  /** Absent: the agent had never been able to write before. */
  since?: number;
}
/** A time in which files can have changed and left `work/` without a trace. */
interface Span { from: number; to: number }

export interface WorkTraces {
  traces: Trace[];
  spans: Span[];
  /** The one that no complete list has ended yet. */
  open?: Span;
  /** Time of the last event. */
  last: number;
  /** When the agent began to write for the first time. */
  agent?: number;
  /** When the last complete list was recorded. */
  listed: number;
}

/**
 * Order comes from positions. If somebody has set the clock back, an event has an earlier time than one before it. A file
 * changed after an event may then have any time from the earliest one that follows, so every beginning moves there.
 */
function tick(state: WorkTraces, event: LedgerEvent): number {
  const now = Date.parse(event.ts);
  if (now < state.last) {
    for (const trace of state.traces) if (trace.since !== undefined) trace.since = Math.min(trace.since, now);
    if (state.agent !== undefined) state.agent = Math.min(state.agent, now);
    if (state.open) state.open.from = Math.min(state.open.from, now);
    state.listed = Math.min(state.listed, now);
  }
  if (state.open) state.open.to = Math.max(state.open.to, now);
  state.last = now;
  return now;
}

/** From when on the agent can have made a file that the last list did not show. */
const beginning = ({ agent, listed }: Pick<WorkTraces, "agent" | "listed">): { since?: number } => (agent === undefined ? {} : { since: Math.max(agent, listed) });

/** A complete list ends a time without one. */
function list(state: WorkTraces, now: number, blob: BlobRef): void {
  state.traces.push({ blob, kind: "manifest", ...beginning(state) });
  if (state.open) state.spans.push(state.open);
  delete state.open;
  state.listed = now;
}

function beginSpan(state: WorkTraces, from: number, now: number): void {
  state.agent ??= from;
  state.open ??= { from, to: now };
}

const rules: Projection<WorkTraces>["on"] = {
  "exec.started": (state, event) => {
    const now = tick(state, event);
    list(state, now, event.data.before);
    beginSpan(state, now, now);
  },
  "exec.completed": (state, event) => {
    const now = tick(state, event);
    // Without a list the time goes on in which the command can have left files that nobody has seen.
    if (event.data.after) list(state, now, event.data.after);
  },
  "workspace.observed": (state, event) => {
    const { last } = state;
    const now = tick(state, event);
    // The first look after a loss, or at a ledger from elsewhere: nobody knows what the agent did before it.
    if (event.data.at === "recovery" && event.data.run === undefined) beginSpan(state, last, now);
    list(state, now, event.data.manifest);
  },
  "workspace.written": (state, event) => {
    const now = tick(state, event);
    const { by, before, blob } = event.data;
    if (by === "restore") return;
    if (before) state.traces.push({ blob: before, kind: "file", ...beginning(state) });
    state.agent ??= now;
    state.traces.push({ blob, kind: "file", since: now });
  },
  "ledger.recovered": (state, event) => {
    const { last } = state;
    const now = tick(state, event);
    if (event.data.lost || event.data.unprovenEnd) beginSpan(state, last, now);
  },
};

export const workTraces: Projection<WorkTraces> = {
  init: () => ({ traces: [], spans: [], last: -Infinity, listed: -Infinity }),
  on: Object.fromEntries(EVENT_TYPES.map((type) => [type, rules[type] ?? tick])) as Projection<WorkTraces>["on"],
};

/** `inconclusive`: the file changed when a command ran, or in a time for which the ledger has no complete list. */
export type OriginFinding = { verdict: "pass" } | { verdict: "fail"; reason: "agent_file" } | { verdict: "inconclusive"; reason: "cannot_determine" };

const UNDETERMINED: OriginFinding = { verdict: "inconclusive", reason: "cannot_determine" };

/** Which content appeared first in which trace. Reads each stored list once, so keep one for as long as the ledger is open. */
export class OriginIndex {
  readonly #read: (blob: BlobRef) => Promise<Uint8Array>;
  readonly #first = new Map<Sha256, number>();
  #known = 0;
  /** A list that cannot be read may have named anything. */
  #isBlind = false;

  constructor(read: (blob: BlobRef) => Promise<Uint8Array>) { this.#read = read; }

  /** Reads what the traces name, from where the last call has ended. One call at a time. */
  async learn(traces: readonly Pick<Trace, "blob" | "kind">[]): Promise<void> {
    for (const { blob, kind } of traces.slice(this.#known)) {
      let hashes: Sha256[] = [];
      try {
        const bytes = await this.#read(blob);
        hashes = kind === "file" ? [sha256(bytes)] : (JSON.parse(new TextDecoder().decode(bytes)) as WorkManifest).map(({ sha256 }) => sha256);
      } catch {
        this.#isBlind = true;
      }
      for (const hash of hashes) if (!this.#first.has(hash)) this.#first.set(hash, this.#known);
      this.#known++;
    }
  }

  /**
   * `present` are the contents of `work/` as they are now; `undefined` if they cannot be listed. `now` is the time of the
   * wall clock with which `changedAt` was written.
   */
  judge({ sha256: hash, changedAt }: OfferedFile, state: Readonly<WorkTraces>, { present, now }: { present: ReadonlySet<Sha256> | undefined; now: number }): OriginFinding {
    const { traces, spans, open, last, agent } = state;
    if (agent === undefined) return { verdict: "pass" };
    const isAfter = (time: number) => changedAt >= time - COARSE_MS;
    const first = this.#first.get(hash);
    const { since } = first !== undefined ? traces[first]! : present?.has(hash) ? beginning(state) : {};
    if (since !== undefined && isAfter(since)) return { verdict: "fail", reason: "agent_file" };
    // The clock is behind the ledger, so the time of the file says nothing.
    if (now < last) return UNDETERMINED;
    // What changed before the agent could write is none of its files.
    if (!isAfter(agent)) return { verdict: "pass" };
    if (!present || this.#isBlind || traces.length > this.#known) return UNDETERMINED;
    return (open && isAfter(open.from)) || spans.some(({ from, to }) => isAfter(from) && changedAt <= to) ? UNDETERMINED : { verdict: "pass" };
  }
}
