// SPDX-License-Identifier: AGPL-3.0-only

import type { Steps } from "../../src/ports/index.ts";
import { within } from "./wait.ts";

export interface Hold {
  /** Resolves when somebody waits at the step. Fails some time after it was asked for and says which steps were passed instead. */
  readonly reached: Promise<void>;
  release(): void;
}

/** Holds, fails or observes the named steps of a server in this process. Every instruction counts for the next passing only. */
export class StepControl implements Steps {
  /** Every step in the order in which it was passed. */
  readonly passed: string[] = [];
  readonly #actions = new Map<string, () => Promise<void> | void>();

  pass(step: string): void {
    this.passed.push(step);
    if (this.#take(step)?.() instanceof Promise) throw new Error(`${step} is passed by synchronous code and cannot be held`);
  }

  async reach(step: string): Promise<void> {
    this.passed.push(step);
    await this.#take(step)?.();
  }

  #take(step: string): (() => Promise<void> | void) | undefined {
    const action = this.#actions.get(step);
    this.#actions.delete(step);
    return action;
  }

  /** Runs `action` when the step is passed. What it throws, the step throws. */
  at(step: string, action: () => Promise<void> | void): void {
    this.#actions.set(step, action);
  }

  fail(step: string, error: Error = new Error(`injected at ${step}`)): void {
    this.at(step, () => { throw error; });
  }

  hold(step: string): Hold {
    const { passed } = this;
    const reached = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    this.at(step, () => {
      reached.resolve();
      return released.promise;
    });
    return {
      // The time runs from here on. Of a hold that nobody asks about, the failure would come up in a later test, in another file.
      get reached() { return within(reached.promise, () => `nobody reached ${step}; passed: ${passed.join(", ")}`); },
      release: () => released.resolve(),
    };
  }
}
