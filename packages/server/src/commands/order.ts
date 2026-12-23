// SPDX-License-Identifier: AGPL-3.0-only

/** Queues in which nobody is decided before those who came earlier. Without a name of a queue nobody waits. */
export class Order {
  /** Settles when everybody who has come so far has left. */
  readonly #last = new Map<string, Promise<void>>();

  /** Takes a place at the end. `leave` has to be called in any case, after the decision or when there will be none. */
  arrive(queue: string | undefined): { readonly turn?: Promise<void> | undefined; leave(): void } {
    if (queue === undefined) return { leave() {} };
    const turn = this.#last.get(queue);
    const { promise, resolve: leave } = Promise.withResolvers<void>();
    // Not only its own place: somebody who is refused at once must not open a way past those before.
    const all = Promise.all([turn, promise]).then(() => { if (this.#last.get(queue) === all) this.#last.delete(queue); });
    this.#last.set(queue, all);
    return { turn, leave };
  }
}
