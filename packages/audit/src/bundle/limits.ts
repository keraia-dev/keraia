// SPDX-License-Identifier: AGPL-3.0-only

import { setImmediate as nextTurn } from "node:timers/promises";

/** docs/bundle-format.md, section 12. The exporter writes nothing above them, and the verifier reads nothing above them. */
export const LIMITS = {
  archive: 4_294_967_294, files: 65_534, name: 200,
  ledger: 2 ** 30, lines: 2_000_000, line: 8 * 2 ** 20,
  /** A JSON file or blob that is parsed, the text of a source, the body of an answer. */
  parsed: 64 * 2 ** 20, depth: 100, report: 256 * 2 ** 20,
} as const;

/** Much longer than a step of the work, and well below the 50 ms after which others would notice. */
const SLICE_MS = 15;

/** Gives the event loop its turn in long work, and ends the work when somebody wants that. The time decides only when, never what comes out. */
export class Pace {
  readonly signal: AbortSignal | undefined;
  #since = performance.now();

  constructor(signal?: AbortSignal) {
    this.signal = signal;
  }

  /** Cheap enough to be called for every item. */
  async step(): Promise<void> {
    this.signal?.throwIfAborted();
    if (performance.now() - this.#since < SLICE_MS) return;
    await nextTurn();
    this.signal?.throwIfAborted();
    this.#since = performance.now();
  }
}
