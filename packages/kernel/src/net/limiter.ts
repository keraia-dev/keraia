// SPDX-License-Identifier: AGPL-3.0-only

/** Milliseconds between requests to a domain and its subdomains (spec 8.7). */
const INTERVALS: Readonly<Record<string, number>> = { "arxiv.org": 3000, "api.semanticscholar.org": 1000 };
const DEFAULT_INTERVAL = 200;

/** Spaces requests per host and remembers how long a server asked to be left alone. */
export class HostLimiter {
  readonly #now: () => number;
  readonly #nextSlot = new Map<string, number>();
  readonly #blockedUntil = new Map<string, number>();

  constructor(now: () => number) { this.#now = now; }

  /** Milliseconds until this request may start, or `undefined` if the server asked for more than `maxBlockMs`. */
  reserve(host: string, maxBlockMs: number): number | undefined {
    const key = Object.keys(INTERVALS).find((domain) => host === domain || host.endsWith(`.${domain}`)) ?? host;
    const now = this.#now();
    const blockedUntil = this.#blockedUntil.get(host) ?? 0;
    if (blockedUntil - now > maxBlockMs) return undefined;
    const slot = Math.max(now, blockedUntil, this.#nextSlot.get(key) ?? 0);
    this.#nextSlot.set(key, slot + (INTERVALS[key] ?? DEFAULT_INTERVAL));
    return slot - now;
  }

  block(host: string, until: number): void {
    this.#blockedUntil.set(host, Math.max(until, this.#blockedUntil.get(host) ?? 0));
  }
}
