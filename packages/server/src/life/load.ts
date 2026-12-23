// SPDX-License-Identifier: AGPL-3.0-only

import { YIELDING, type Yielding } from "../ports/index.ts";

/** Time between two looks at the load. */
export const SAMPLE_MS = 1_000;
/** Samples that count together: ten seconds. */
const WINDOW = 10;
const GIB = 1024 ** 3;

/** [estimated] What starts each level: how late timers are, and the memory of the process (READ-15). */
const LEVELS: readonly { readonly lagMs: number; readonly memory: number }[] = [
  { lagMs: 50, memory: Infinity },
  { lagMs: 200, memory: GIB },
  { lagMs: 1_000, memory: 1.5 * GIB },
];
/** A level ends below these parts of its thresholds. Memory comes back slowly, and half of it perhaps never. */
const CALM = { lagMs: 0.5, memory: 0.9 };

/**
 * How overloaded the process is: 0 for not at all, then one level for each entry of `YIELDING`. Up at once, down one
 * level after ten calm seconds. One long pause is no load: a slow sync or a machine that slept is over when it is seen.
 */
export class LoadGauge {
  #level = 0;
  #lags: number[] = [];
  #calm = 0;

  get level(): number { return this.#level; }

  yields(work: Yielding): boolean { return this.#level > YIELDING.indexOf(work); }

  sample(lagMs: number, memory: number): void {
    this.#lags = [...this.#lags, lagMs].slice(-WINDOW);
    const lag = this.#lags.toSorted((a, b) => b - a)[1] ?? 0;
    const reached = LEVELS.findLastIndex((level) => lag > level.lagMs || memory > level.memory) + 1;
    if (reached >= this.#level) {
      this.#level = reached;
      this.#calm = 0;
      return;
    }
    const { lagMs: lagLimit, memory: memoryLimit } = LEVELS[this.#level - 1]!;
    const calm = lag < lagLimit * CALM.lagMs && !(memory > memoryLimit * CALM.memory);
    this.#calm = calm ? this.#calm + 1 : 0;
    if (this.#calm < WINDOW) return;
    this.#level--;
    this.#calm = 0;
  }
}
