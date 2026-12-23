// SPDX-License-Identifier: AGPL-3.0-only

import type { Actor } from "@keraia/schema";

export type HumanActor = Extract<Actor, { kind: "human" }>;

/** The account the server runs under, as the system knows it. Never from the environment or a request. */
export interface Identity {
  readonly username: string;
  /** `human.display_name` of keraia.toml. */
  readonly display?: string;
}

/**
 * Proof that a person asked. The writer accepts an event with a human actor only together with one of these.
 *
 * Made only where a request of a person comes in: in `src/http/` and in the commands of packages/cli. The architecture
 * test looks for `HumanContext.of`, so a loop, a timer, a recovery or a model cannot act as the human by mistake.
 */
export class HumanContext {
  readonly actor: HumanActor;

  private constructor(actor: HumanActor) {
    this.actor = actor;
  }

  static of({ username, display }: Identity): HumanContext {
    return new HumanContext(Object.freeze({ kind: "human", username, ...(display !== undefined && { display }) }));
  }
}
