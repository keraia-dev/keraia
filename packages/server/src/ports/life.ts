// SPDX-License-Identifier: AGPL-3.0-only

import type { Lifecycle, ReadOnlyReason } from "@keraia/host";
import type { ServerStatus } from "../contract/index.ts";

export type WarningCode = ServerStatus["warnings"][number]["code"];

/** The signal with which the launcher ends a server that it starts again at once: streams get `bye` with `restarting`. All others mean `stopping`. */
export const RESTART_SIGNAL = "SIGUSR2";
/**
 * The signal of `keraia stop`, and of a terminal that closes. Like `RESTART_SIGNAL` it leaves the stop its time however
 * often it comes, because several people can ask at once. A second SIGTERM or SIGINT means that nobody waits any longer.
 */
export const STOP_SIGNAL = "SIGHUP";

/**
 * What gives way under load, from the first to the last (LIFE-11). `live`: `delta` and `progress` become rarer. `jobs`:
 * no queued job starts. `requests`: heavy reads and new input are refused with `overloaded`. The list is complete: a
 * check, a probe, a gate, a sync, a ledger frame, a decision, a stop and health never give way, and what cannot run now
 * runs later or stays `pending`. Modules of packages/host cannot ask, so the generator never learns of it.
 */
export const YIELDING = ["live", "jobs", "requests"] as const;
export type Yielding = (typeof YIELDING)[number];

/**
 * LIFE. State of the server and the order in which it ends. States only go forward: `starting`, `ready`, then perhaps
 * `read_only`, then `stopping`.
 */
export interface Life extends Lifecycle {
  /** A new object after each change; the old one stays as it was. */
  readonly status: ServerStatus;
  /** Called synchronously after each change. */
  onChange(listener: (status: ServerStatus) => void): void;
  /** Only while `starting`. */
  progress(done: number, total: number): void;
  ready(): void;
  /** Sets or removes a warning that clients show. */
  warn(code: WarningCode, on: boolean): void;
  /** Whether this has to give way now. Ask each time; never keep the answer. */
  yields(work: Yielding): boolean;
  /**
   * A look at what others can change behind our back: folder, socket, free space. Called every few seconds from `ready`
   * until the stop, also in `read_only`, never twice at the same time, and once after the machine slept. An exception is
   * logged and changes nothing.
   */
  onWatch(look: () => Promise<void> | void): void;
  /** `ready` → `read_only`, then the hooks of `WORK_STAGES`. Nothing happens in any other state. */
  degrade(why: ReadOnlyReason): Promise<void>;
  /** Every hook that has not run yet, stage by stage. A second call returns the same promise. */
  stop(why: "stopping" | "restarting"): Promise<void>;
}
