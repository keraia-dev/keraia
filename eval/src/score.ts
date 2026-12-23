// SPDX-License-Identifier: AGPL-3.0-only

import type { Truth } from "./data.ts";
import type { Outcome, Said } from "./tools.ts";

/** A share with its 95% interval after Wilson, which stays inside 0..1 and is not empty at 0 of n. */
export interface Share { k: number; n: number; share: number; low: number; high: number }

const Z = 1.959963984540054;

export function share(k: number, n: number): Share {
  if (n === 0) return { k, n, share: Number.NaN, low: 0, high: 1 };
  const [p, z2] = [k / n, Z * Z];
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return { k, n, share: p, low: k === 0 ? 0 : Math.max(0, centre - half), high: k === n ? 1 : Math.min(1, centre + half) };
}

/** Three ways to read a tool, from its hardest statement to everything that is not a clean pass. */
export const READINGS = {
  "says wrong": ["wrong"],
  "wrong or a remark": ["wrong", "remark"],
  "anything but a clean pass": ["wrong", "remark", "undecided"],
} as const satisfies Record<string, readonly Outcome[]>;
export type Reading = keyof typeof READINGS;

export interface Judged { id: string; truth: Truth; kind: string; said: Said }

/** What a tool did not mention was not checked, and that is no pass. */
export const NOT_REPORTED: Said = { outcome: "undecided", why: ["not reported"] };

export interface Row { found: Share; missed: Share; undecided: Share; falseAlarms: Share; undecidedGenuine: Share; precision: Share }

export function tally(judged: readonly Judged[], reading: Reading): Row {
  const positive: readonly Outcome[] = READINGS[reading];
  const [wrong, genuine] = [judged.filter(({ truth }) => truth === "wrong"), judged.filter(({ truth }) => truth === "genuine")];
  const flagged = (list: readonly Judged[]) => list.filter(({ said }) => positive.includes(said.outcome)).length;
  const open = (list: readonly Judged[]) => list.filter(({ said }) => said.outcome === "undecided" && !positive.includes("undecided")).length;
  return {
    found: share(flagged(wrong), wrong.length), missed: share(wrong.length - flagged(wrong) - open(wrong), wrong.length), undecided: share(open(wrong), wrong.length),
    falseAlarms: share(flagged(genuine), genuine.length), undecidedGenuine: share(open(genuine), genuine.length), precision: share(flagged(wrong), flagged(wrong) + flagged(genuine)),
  };
}

/** Exact two-sided McNemar test: how likely so uneven a split is if both tools were equally good. */
export function mcnemar(onlyA: number, onlyB: number): number {
  const n = onlyA + onlyB;
  let tail = 0;
  let term = 0.5 ** n;
  for (let i = 0; i <= Math.min(onlyA, onlyB); i++) { tail += term; term = (term * (n - i)) / (i + 1); }
  return Math.min(1, 2 * tail);
}

/** On which references two tools differ in being right, under the first reading. */
export function compare(a: readonly Judged[], b: readonly Judged[]): Record<Truth, { onlyA: string[]; onlyB: string[]; p: number }> {
  const other = new Map(b.map((one) => [one.id, one]));
  const isRight = ({ truth, said }: Judged) => (truth === "wrong") === (said.outcome === "wrong");
  const of = (truth: Truth) => {
    const pairs = a.filter((one) => one.truth === truth && other.has(one.id));
    const onlyA = pairs.filter((one) => isRight(one) && !isRight(other.get(one.id)!)).map(({ id }) => id);
    const onlyB = pairs.filter((one) => !isRight(one) && isRight(other.get(one.id)!)).map(({ id }) => id);
    return { onlyA, onlyB, p: mcnemar(onlyA.length, onlyB.length) };
  };
  return { wrong: of("wrong"), genuine: of("genuine") };
}
