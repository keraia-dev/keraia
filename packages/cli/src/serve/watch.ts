// SPDX-License-Identifier: AGPL-3.0-only

import { askHealth, publishedServer } from "@keraia/server/client";

/** As long as a server makes progress, whoever has started it waits; without a step for this long it counts as unresponsive (server.md 2.3). */
export const STALL_MS = 30_000;
const [PAUSE_MS, LONGEST_PAUSE_MS] = [20, 500];

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Waits until a condition holds. `false`: not in this time. */
export async function until(holds: () => boolean, limitMs: number): Promise<boolean> {
  for (const end = performance.now() + limitMs; !holds(); await sleep(PAUSE_MS)) if (performance.now() > end) return false;
  return true;
}

export type Followed = { readonly instance: string } | "gone" | "silent";

/**
 * Waits for a server until `getHealth` has answered through the published path that it serves this folder and is ready.
 * One that cannot write any more counts as well: people need it to see why. A socket that nobody answers proves nothing
 * about a server that lives, so only the lock tells that it is `gone`.
 */
export async function follow(root: string, pid: number, isGone: () => boolean, stallMs = STALL_MS): Promise<Followed> {
  let steps = "";
  let since = performance.now();
  for (let pause = PAUSE_MS;; pause = Math.min(pause * 1.5, LONGEST_PAUSE_MS)) {
    if (isGone()) return "gone";
    const published = publishedServer(root);
    const health = published && await askHealth(published.socket);
    const isOurs = health?.pid === pid && health.instance === published?.instance;
    if (isOurs && health.project?.root === root && (health.status.state === "ready" || health.status.state === "read_only")) return { instance: health.instance };
    const step = JSON.stringify([published?.instance, isOurs && health.status.state, isOurs && health.status.progress]);
    if (step !== steps) [steps, since] = [step, performance.now()];
    if (performance.now() - since > stallMs) return "silent";
    await sleep(pause);
  }
}
