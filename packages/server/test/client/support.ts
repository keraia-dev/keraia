// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { after } from "node:test";
import { Client, type ClientOptions, type Launch } from "../../src/client/client.ts";
import type { Question } from "../../src/client/questions.ts";
import type { LedgerEvent } from "../../src/contract/index.ts";
import { ManualClock } from "../support/seams.ts";

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Lets the sockets work until it is so. The clock of the client goes with the real one, `factor` times as fast, unless a
 * test moves it; so no time limit runs out because the machine is busy.
 */
export async function eventually(clock: ManualClock, what: string | (() => string), holds: () => boolean, factor = 1): Promise<void> {
  const end = performance.now() + 30_000;
  for (let last = performance.now(); !holds();) {
    if (performance.now() > end) assert.fail(`not in time: ${typeof what === "string" ? what : what()}`);
    await sleep(1);
    const now = performance.now();
    clock.advance((now - last) * factor);
    last = now;
  }
}
/** Some real time, in which nothing should happen. The clock goes along. */
export async function meanwhile(clock: ManualClock, ms: number, factor = 1): Promise<void> {
  const end = performance.now() + ms;
  await eventually(clock, "some time", () => performance.now() >= end, factor);
}

export interface Followed {
  readonly client: Client;
  readonly clock: ManualClock;
  /** Every event the library has handed over, in order. */
  readonly events: { readonly event: LedgerEvent; readonly isNow: boolean }[];
  /** What a person was asked, and what was taken back. */
  readonly asked: Question[];
  readonly closed: Question[];
  /** The phases in order. */
  readonly phases: string[];
  replaced: number;
  launches: number;
  until(what: string, holds: () => boolean, factor?: number): Promise<void>;
  live(): Promise<void>;
}

/** A client with a clock of the test, that notes what it says. It is closed after the test file. */
export function follow(root: string, { launch, onEvent, clock = new ManualClock(), ...options }: Partial<Omit<ClientOptions, "launch" | "clock">> & { launch?: Launch; clock?: ManualClock } = {}): Followed {
  const seen: Followed = {
    clock, events: [], asked: [], closed: [], phases: [], replaced: 0, launches: 0,
    client: new Client({
      root, name: "keraia-test/0", clock, ...options,
      ...(launch && { launch: () => { seen.launches++; return launch(); } }),
      onEvent: (event, isNow) => { onEvent?.(event, isNow); seen.events.push({ event, isNow }); },
      onQuestion: (question) => { seen.asked.push(question); }, onQuestionClosed: (question) => { seen.closed.push(question); },
      onReplaced: () => { seen.replaced++; },
      onChange: () => { if (seen.client.phase !== seen.phases.at(-1)) seen.phases.push(seen.client.phase); options.onChange?.(); },
    }),
    until: (what, holds, factor) => eventually(clock, () => `${what}; phase ${seen.client.phase}, ${JSON.stringify([seen.client.interruption, seen.client.problem])}`, holds, factor),
    live: () => seen.until("live", () => seen.client.phase === "live"),
  };
  after(() => { seen.client.close(); });
  seen.client.start();
  return seen;
}

export const seqs = ({ events }: Followed): number[] => events.map(({ event }) => event.seq);
export const upTo = (last: number, first = 0): number[] => Array.from({ length: last - first + 1 }, (_, index) => first + index);
