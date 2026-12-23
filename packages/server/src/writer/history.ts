// SPDX-License-Identifier: AGPL-3.0-only

import type { Ledger } from "@keraia/kernel/core";
import type { LedgerEvent, LedgerPosition } from "@keraia/schema";
import type { Cursor } from "../contract/index.ts";
import { type History, type State, cursorOf, parseCursor } from "../ports/index.ts";
import { withState } from "./transaction.ts";

/** Reads from the events the kernel holds in memory. START-02 and READ-15 ask for reading them from the file by offset. */
export class LedgerHistory implements History {
  readonly #ledger: Ledger;

  constructor(ledger: Ledger) {
    this.#ledger = ledger;
  }

  get head(): LedgerPosition { return this.#ledger.head; }
  get bytes(): number { return this.#ledger.size; }

  read<T>(build: (state: State) => T): T { return withState(this.#ledger, build); }

  find(cursor: Cursor): LedgerPosition | undefined {
    const parsed = parseCursor(cursor);
    const event = parsed && this.#ledger.events[parsed.seq];
    return event && cursorOf(event) === cursor ? { seq: event.seq, hash: event.hash } : undefined;
  }

  after(seq: number, maxBytes: number): readonly LedgerEvent[] {
    const { events } = this.#ledger;
    let end = seq + 1;
    for (let bytes = 0; end < events.length && (end === seq + 1 || bytes < maxBytes); end++) bytes += JSON.stringify(events[end]).length;
    return events.slice(seq + 1, end);
  }

  command(key: string): readonly LedgerEvent[] | undefined { return this.#ledger.eventsOf(key); }
}
