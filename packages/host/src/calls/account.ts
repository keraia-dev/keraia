// SPDX-License-Identifier: AGPL-3.0-only

import type { StopEvent } from "@keraia/providers";
import type { Clock, HostPorts } from "../ports.ts";
import { Gate, type Slot } from "./gate.ts";

type Upstream = NonNullable<Parameters<HostPorts["life"]["upstream"]>[2]>;

export type Stop = StopEvent & { retryInMs?: number };

/** A time of the monotonic clock as clients see it. A provider may name one that no calendar has. */
export function wallTime(clock: Clock, monotonic: number): string {
  return new Date(Math.min(clock.now() + monotonic - clock.monotonic(), 8.64e15)).toISOString();
}

/** What all models with one address and one key share: the gate, and what clients are told about the provider. */
export class Account {
  readonly name: string;
  readonly gate: Gate;
  readonly #ports: Pick<HostPorts, "clock" | "life">;
  /** From the gate. It counts before everything else, because it says when things go on. */
  #paused: Upstream | null = null;
  /** From the last end of a request. */
  #trouble: Upstream | null = null;
  #told = "null";

  constructor(name: string, ports: Pick<HostPorts, "clock" | "life">, options: { random: () => number; longestPauseMs: number }) {
    this.name = name;
    this.#ports = ports;
    this.gate = new Gate({
      clock: ports.clock, ...options,
      onPause: (until) => {
        this.#paused = until === null ? null : { state: "throttled", until: wallTime(ports.clock, until) };
        this.#tell();
      },
    });
  }

  /** Gives the slot back and draws the conclusions for everybody else. */
  over(slot: Slot, stop: Stop): void {
    const { clock } = this.#ports;
    const at = (ms: number | undefined) => (ms === undefined ? {} : { until: wallTime(clock, clock.monotonic() + ms) });
    if (stop.reason !== "error") this.#trouble = null;
    else if (["server_error", "transport", "timeout"].includes(stop.error.kind)) this.#trouble = { state: "unreachable", ...at(stop.retryInMs) };
    else if (stop.error.kind === "quota" && stop.error.retryAfterMs !== undefined) this.#trouble = { state: "throttled", ...at(stop.error.retryAfterMs) };
    else if (stop.error.kind !== "aborted") this.#trouble = null; // it has answered, if only to refuse
    if (stop.reason === "error" && stop.error.kind === "rate_limited") slot.leave("throttled", stop.error.retryAfterMs);
    else slot.leave(stop.reason === "error" ? "failed" : "answered");
    this.#tell();
  }

  #tell(): void {
    const state = this.#paused ?? this.#trouble;
    const said = JSON.stringify(state);
    if (said === this.#told) return;
    this.#told = said;
    this.#ports.life.upstream("provider", this.name, state);
  }
}
