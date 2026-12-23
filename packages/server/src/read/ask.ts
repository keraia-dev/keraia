// SPDX-License-Identifier: AGPL-3.0-only

import type { Slug } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { State } from "../ports/index.ts";
import type { Draft } from "./draft.ts";
import type { DocumentLook, Look } from "./look.ts";

/** One answer being written: where the ledger is, what is known there, and the gaps for stored texts. */
export interface Ask {
  readonly state: State;
  readonly look: Look;
  readonly draft: Draft;
  /** `received: true` for an act from the part of the ledger that a person has accepted from elsewhere (README 3.4). */
  received(seq: number): { received: true } | undefined;
}

/** Fails if there is no such document. Its slug may be reserved by a session whose plan nobody has confirmed. */
export function documentIn({ look }: Ask, slug: Slug): DocumentLook {
  const document = look.document(slug);
  if (!document) throw refuse("not_found");
  return document;
}
