// SPDX-License-Identifier: AGPL-3.0-only

import type { Probability } from "@keraia/schema";

const STEPS = 10_000;
/** A two-sided interval of 95% leaves one part in forty at each end. */
const TAIL = 40n;

const decimal = (steps: number): Probability => `${Math.floor(steps / STEPS)}.${String(steps % STEPS).padStart(4, "0")}`;

/** How likely at most `count` of `total` succeed if each does with `steps`/10,000, as a numerator over 10,000^total. In whole numbers, so that every implementation finds the same. */
function atMost(count: number, total: number, steps: number): bigint {
  // The shorter side has the smaller numbers.
  if (count > total / 2) return BigInt(STEPS) ** BigInt(total) - atMost(total - count - 1, total, STEPS - steps);
  const [hit, miss] = [BigInt(steps), BigInt(STEPS - steps)];
  let [ways, power, sum] = [1n, 1n, 0n];
  for (let i = 0; i <= count; i++) {
    sum = sum * miss + ways * power;
    ways = (ways * BigInt(total - i)) / BigInt(i + 1);
    power *= hit;
  }
  return sum * miss ** BigInt(total - count);
}
const isUnlikely = (numerator: bigint, total: number): boolean => numerator * TAIL <= BigInt(STEPS) ** BigInt(total);

/** The least number of steps for which `holds`, which stays true from there on. */
function first(holds: (steps: number) => boolean): number {
  let [no, yes] = [-1, STEPS];
  while (yes - no > 1) {
    const middle = (no + yes) >> 1;
    if (holds(middle)) yes = middle;
    else no = middle;
  }
  return yes;
}

/**
 * The 95% interval of Clopper and Pearson for a share of which `caught` of `total` were seen, with four decimals. Both ends
 * are rounded outwards: the interval never claims more than the data. Without data it is everything.
 */
export function clopperPearson(caught: number, total: number): { low: Probability; high: Probability } {
  const low = caught === 0 ? 0 : first((steps) => !isUnlikely(atMost(total - caught, total, STEPS - steps), total)) - 1;
  const high = caught === total ? STEPS : first((steps) => isUnlikely(atMost(caught, total, steps), total));
  return { low: decimal(low), high: decimal(high) };
}

/** `caught` of `total` with four decimals, rounded down, so that 1.0000 means all. */
export const share = (caught: number, total: number): Probability => decimal(Math.floor((caught * STEPS) / total));

/** Compares two shares exactly: `caught` of `total` with a decimal of the policy. Nothing seen is less than any limit. */
export function isBelow(caught: number, total: number, limit: Probability): boolean {
  const [whole, fraction = ""] = limit.split(".") as [string, string?];
  return total === 0 || BigInt(caught) * 10n ** BigInt(fraction.length) < BigInt(whole + fraction) * BigInt(total);
}

/** `share` of `count`, rounded up, without the errors of floating numbers. */
export function shareOf(share: Probability, count: number): number {
  const [whole, fraction = ""] = share.split(".") as [string, string?];
  const scale = 10n ** BigInt(fraction.length);
  return Number((BigInt(whole + fraction) * BigInt(count) + scale - 1n) / scale);
}

/** Compares two probabilities as they are written: 0.65, 0.650 and 0.6500 are equal. */
export function compareProbabilities(a: Probability, b: Probability): number {
  const digits = (text: string) => { const [whole, fraction = ""] = text.split(".") as [string, string?]; return whole + fraction.padEnd(Math.max(a.length, b.length), "0"); };
  return digits(a) < digits(b) ? -1 : digits(a) > digits(b) ? 1 : 0;
}
