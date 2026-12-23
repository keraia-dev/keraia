// SPDX-License-Identifier: AGPL-3.0-only

import { sha256 } from "@keraia/kernel/core";
import type { Sha256 } from "@keraia/schema";

const HEAD = "sha256:".length;

/** Chance that follows from a seed, so that a drawing can be repeated and nobody can repeat it until it suits him. */
export class Draw {
  readonly #seed: string;
  #count = 0;

  /** `use` separates drawings from one seed. */
  constructor(seed: Sha256, use: string) {
    this.#seed = `${seed}:${use}`;
  }

  /** A whole number from 0 up to `n`, which is not in it. 48 bits, so for the sizes of a document every value is as likely. */
  below(n: number): number {
    return parseInt(sha256(`${this.#seed}:${this.#count++}`).slice(HEAD, HEAD + 12), 16) % n;
  }

  shuffled<T>(items: Iterable<T>): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.below(i + 1);
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  }
}
