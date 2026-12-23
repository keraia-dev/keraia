// SPDX-License-Identifier: AGPL-3.0-only

/**
 * One act in `work/` at a time. While a command runs, everything that changes counts as its work, so whatever else writes
 * there waits, or is told that it cannot (WORK-07). First come, first served: whoever gives the lock back hands it to the
 * next one himself, so nobody comes in between and nobody is forgotten (WORK-19).
 */
export class WorkLock {
  #isHeld = false;
  readonly #waiting: ((release: () => void) => void)[] = [];

  /** A function that gives the lock back, or `undefined` if somebody has it. */
  tryTake(): (() => void) | undefined { return this.#isHeld ? undefined : this.#give(); }

  /** Rejects with the reason of `signal` when that fires first. */
  take(signal?: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason as Error);
      const release = this.tryTake();
      if (release) return resolve(release);
      const enter = (given: () => void) => {
        signal?.removeEventListener("abort", leave);
        resolve(given);
      };
      const leave = () => {
        this.#waiting.splice(this.#waiting.indexOf(enter), 1);
        reject(signal!.reason as Error);
      };
      this.#waiting.push(enter);
      signal?.addEventListener("abort", leave, { once: true });
    });
  }

  #give(): () => void {
    this.#isHeld = true;
    let isOver = false;
    return () => {
      if (isOver) return;
      isOver = true;
      this.#isHeld = false;
      this.#waiting.shift()?.(this.#give());
    };
  }
}
