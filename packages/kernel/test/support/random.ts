// SPDX-License-Identifier: AGPL-3.0-only

// Seeded generators for property-style tests. A failure names the seed of the exact case,
// so `KERAIA_SEED=<n>` replays it alone.

export class Random {
  #state: number;
  constructor(seed: number) { this.#state = seed >>> 0; }

  /** mulberry32 */
  next(): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let t = this.#state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  }
  int(min: number, max: number): number { return min + Math.floor(this.next() * (max - min + 1)); }
  pick<T>(items: readonly T[]): T { return items[this.int(0, items.length - 1)]!; }
  bytes(size: number): Uint8Array { return Uint8Array.from({ length: size }, () => this.int(0, 255)); }

  /** Strings that hurt serializers: controls, quotes, separators, combining marks, astral characters. */
  string(max = 12): string {
    const alphabet = ["a", "Z", "0", '"', "\\", "/", "\n", "\r", "\t", "\b", "\u0000", "\u001f", "\u007f", "\u0080", "é", "e\u0301", "\u2028", "\u2029", "€", "\ufb33", "\uffff", "😀", "𝒳", "__proto__", " "];
    return Array.from({ length: this.int(0, max) }, () => this.pick(alphabet)).join("");
  }
  json(depth = 3): unknown {
    switch (this.int(0, depth > 0 ? 6 : 4)) {
      case 0: return null;
      case 1: return this.next() < 0.5;
      case 2: return this.pick([0, 1, -1, 42, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, this.int(-1e9, 1e9)]);
      case 3: case 4: return this.string();
      case 5: return Array.from({ length: this.int(0, 4) }, () => this.json(depth - 1));
      default: return Object.fromEntries(Array.from({ length: this.int(0, 5) }, () => [this.string(4), this.json(depth - 1)]));
    }
  }
}

export function forAll(cases: number, property: (random: Random) => void): void {
  const only = process.env["KERAIA_SEED"];
  for (let seed = only ? Number(only) : 1; seed <= (only ? Number(only) : cases); seed++) {
    try {
      property(new Random(seed));
    } catch (cause) {
      throw new Error(`property failed for seed ${seed}: ${(cause as Error).message}`, { cause });
    }
  }
}
