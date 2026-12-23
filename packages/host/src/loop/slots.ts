// SPDX-License-Identifier: AGPL-3.0-only

/** The right to make one step. Given back after each, so that sessions take turns (RUN-30). */
export type Slot = () => void;

export class Slots {
  readonly #most: number;
  #taken = 0;
  readonly #queue: ((slot: Slot) => void)[] = [];

  constructor(most: number) { this.#most = most; }

  get isFull(): boolean { return this.#taken >= this.#most; }

  /** In the order of the asking. `undefined` when `signal` fires first. */
  enter(signal: AbortSignal): Promise<Slot | undefined> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve(undefined);
      if (!this.isFull) return resolve(this.#slot());
      const admit = (slot: Slot) => {
        signal.removeEventListener("abort", leave);
        resolve(slot);
      };
      const leave = () => {
        this.#queue.splice(this.#queue.indexOf(admit), 1);
        resolve(undefined);
      };
      this.#queue.push(admit);
      signal.addEventListener("abort", leave, { once: true });
    });
  }

  #slot(): Slot {
    this.#taken += 1;
    let isHeld = true;
    return () => {
      if (!isHeld) return;
      isHeld = false;
      this.#taken -= 1;
      if (this.#queue.length > 0) this.#queue.shift()!(this.#slot());
    };
  }
}
