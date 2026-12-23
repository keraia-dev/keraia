// SPDX-License-Identifier: AGPL-3.0-only

import { KERNEL_ACTOR, type Projection } from "@keraia/kernel/core";
import type { DocumentId, Ulid } from "@keraia/schema";
import type { Recovery } from "../ports.ts";

interface OpenAttempt { call: Ulid; attempt: number; session: Ulid | undefined; doc: DocumentId | null }

/** Requests without an end, in the order of the ledger. */
const openAttempts: Projection<Map<string, OpenAttempt>> = {
  init: () => new Map(),
  on: {
    "model.requested": (open, { data: { call, attempt }, session, doc }) => { open.set(`${call}/${attempt}`, { call, attempt, session, doc }); },
    "model.responded": (open, { data: { call, attempt } }) => { open.delete(`${call}/${attempt}`); },
  },
};

/**
 * What a server that died had asked is closed as broken off, with a usage nobody knows (MODEL-07). Its text was never
 * recorded, and nobody asks again until a person wants it. Before RUN closes the turns these requests belong to.
 */
export const closeOpenCalls: Recovery = {
  name: "model_calls",
  order: 10,
  closing(tx) {
    for (const { call, attempt, session, doc } of tx.of(openAttempts).values()) {
      tx.append({ type: "model.responded", actor: KERNEL_ACTOR, ...(session === undefined ? { doc } : { session }), data: { call, attempt, outcome: "error", error: "aborted" } });
    }
  },
};
