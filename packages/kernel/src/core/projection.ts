// SPDX-License-Identifier: AGPL-3.0-only

import type { EventType, LedgerEvent } from "@keraia/schema";

/**
 * State derived from the ledger. Handlers change `state` in place and must depend on nothing
 * but the state and the event, so that replaying the same events gives the same state.
 */
export interface Projection<S extends object> {
  init(): S;
  on: { readonly [T in EventType]?: (state: S, event: LedgerEvent<T>) => void };
}

export function foldEvents<S extends object>(events: Iterable<LedgerEvent>, projection: Projection<S>, state: S = projection.init()): S {
  for (const event of events) (projection.on[event.type] as ((state: S, event: LedgerEvent) => void) | undefined)?.(state, event);
  return state;
}
