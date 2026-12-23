// SPDX-License-Identifier: AGPL-3.0-only

import type { BlobStore, HandleIssuer, Ledger, Projection, Runtime } from "@keraia/kernel/core";
import type { EventType, LedgerPosition, NewEvent } from "@keraia/schema";
import type { HumanActor, KernelScope, State, Transaction } from "../ports/index.ts";

/** The state at the head, for as long as the call lasts that was given it. */
export class LedgerState implements State {
  readonly #ledger: Ledger;
  #over = false;

  constructor(ledger: Ledger) {
    this.#ledger = ledger;
  }

  protected get ledger(): Ledger {
    if (this.#over) throw new Error("the state was used after the call that received it had ended");
    return this.#ledger;
  }

  get head(): LedgerPosition { return this.ledger.head; }
  of<S extends object>(projection: Projection<S>): Readonly<S> { return this.ledger.project(projection); }
  end(): void { this.#over = true; }
}

/** Runs `use` with a state that is worthless afterwards. */
export function withState<T>(ledger: Ledger, use: (state: State) => T): T {
  const state = new LedgerState(ledger);
  try {
    return use(state);
  } finally {
    state.end();
  }
}

export interface TransactionParts {
  readonly ledger: Ledger;
  readonly blobs: BlobStore;
  readonly handles: HandleIssuer;
  readonly runtime: Runtime;
}
export interface Permission {
  readonly human: HumanActor | undefined;
  readonly only: ReadonlySet<EventType> | undefined;
}

/** Collects the events of one command. Nothing reaches the ledger before `decide` has returned. */
export class PendingTransaction extends LedgerState implements Transaction {
  readonly events: NewEvent[] = [];
  readonly kernel: KernelScope;
  readonly #permission: Permission;
  #kernelAppended = false;

  constructor({ ledger, blobs, handles, runtime }: TransactionParts, permission: Permission) {
    super(ledger);
    this.#permission = permission;
    // `Ledger` has private members, so no other object has its type. The document kernel only calls these methods.
    this.kernel = { ledger: this.#collector() as unknown as Ledger, blobs, handles, runtime };
  }

  append(...events: readonly NewEvent[]): void {
    void this.ledger;
    for (const event of events) this.#admit(event);
    this.events.push(...events);
  }

  #admit({ type, actor }: NewEvent): void {
    const { human, only } = this.#permission;
    if (only && !only.has(type)) throw new Error(`${type} may not be recorded here`);
    if (actor.kind !== "human") return;
    if (!human) throw new Error(`${type} names a person, but no person asked for this command`);
    if (actor.username !== human.username || actor.display !== human.display) throw new Error(`${type} names another person than the one who asked`);
  }

  #collector(): Pick<Ledger, "head" | "events" | "project" | "append" | "eventsOf"> {
    const readable = (): Ledger => {
      if (this.#kernelAppended) throw new Error("a kernel command read the ledger after it had appended; its first events are not there yet, so it needs two commands");
      return this.ledger;
    };
    return {
      get head() { return readable().head; },
      get events() { return readable().events; },
      eventsOf: (key) => readable().eventsOf(key),
      project: (projection) => readable().project(projection),
      append: (batch) => {
        this.append(...batch);
        this.#kernelAppended ||= batch.length > 0;
        return [];
      },
    };
  }
}
