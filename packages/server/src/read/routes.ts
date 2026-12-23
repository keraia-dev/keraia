// SPDX-License-Identifier: AGPL-3.0-only

import type { ProjectConfig } from "@keraia/schema";
import type { QueryOperation } from "../contract/index.ts";
import { type Core, type Projected, type QueryBody, type QueryRequest, parseCursor } from "../ports/index.ts";
import type { Ask } from "./ask.ts";
import { Draft, type DraftRules, Texts } from "./draft.ts";
import type { Evidence } from "./evidence.ts";
import { Looks } from "./look.ts";

/** Stored texts in memory: records of works, messages, passages. */
const TEXT_BYTES_HELD = 32 * 1024 * 1024;

export type Asking = Ask & { readonly core: Core; readonly config: ProjectConfig };

/** Makes the routes of this folder. All of them share one look at the ledger and one store of texts. */
export function answers(core: Core, evidence: Evidence): <Op extends QueryOperation>(write: (ask: Asking, params: QueryRequest<Op>["params"]) => QueryBody<Op>, rules?: Pick<DraftRules, "refuses">) => Projected<Op> {
  const looks = new Looks(core.queries.projection);
  const texts = new Texts(core.blobs, TEXT_BYTES_HELD, evidence.report);
  const until = core.site.received && parseCursor(core.site.received.until)?.seq;
  const received = (seq: number) => (until !== undefined && seq <= until ? { received: true as const } : undefined);
  return (write, { refuses } = { refuses: false }) => ({
    read(state, { params }) {
      const draft = new Draft(texts, { refuses, recorded: evidence.recorded });
      return draft.answer(write({ state, look: looks.at(state), draft, received, core, config: core.site.config }, params));
    },
  });
}
