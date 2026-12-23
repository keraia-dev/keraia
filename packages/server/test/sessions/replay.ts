// SPDX-License-Identifier: AGPL-3.0-only

import type { State } from "@keraia/host";
import type { LedgerEvent } from "@keraia/schema";

/** The state that these events alone make, whatever else a ledger has. */
export function replay(events: readonly LedgerEvent[]): Pick<State, "of"> {
  const states = new Map<object, object>();
  return { of(projection) {
    if (!states.has(projection)) {
      const state = projection.init();
      for (const event of events) (projection.on as Record<string, (state: object, event: LedgerEvent) => void>)[event.type]?.(state, event);
      states.set(projection, state);
    }
    return states.get(projection) as ReturnType<typeof projection.init>;
  } };
}
