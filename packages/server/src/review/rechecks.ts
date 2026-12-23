// SPDX-License-Identifier: AGPL-3.0-only

// Repeated checks (REVIEW-12, WRITER-17). A result counts only with the glossary and the policy it was computed with, so
// after a change every claim with such a check is `pending` at once. The new results follow here, in commands that fit into
// the limits and between which others have their turn. What is still to do follows from the ledger, also after a crash.

import { activeHead, createFollowUp, sessionsState } from "@keraia/host";
import { DocumentView, REQUIRED_CHECKS, documentState, recheckClaims } from "@keraia/kernel/document";
import type { LedgerEvent, Slug, Ulid } from "@keraia/schema";
import type { Core, State } from "../ports/index.ts";

/** More checks than any claim has. */
const CHECKS_OF_A_CLAIM = 20;
/** One command stands in the way of all others, and 200 claims take half a second. */
const MOST_CLAIMS = 16;

/** Claims without a result that counts for a check they must have. A new claim always has all of them. */
export const lapsed = (view: DocumentView): Ulid[] => [...view.claims.values()]
  .filter(({ state, current }) => state !== "retracted" && REQUIRED_CHECKS[current.content.kind].some((code) => view.checksOf(current, code).length === 0)).map(({ id }) => id);

export interface Rechecks {
  /** Looks through all documents, for what was left when the last process ended. */
  wake(): void;
}

/** `done` hears of every document whose claims have been checked again. */
export function createRechecks(core: Pick<Core, "journal" | "clock" | "log" | "life" | "limits">, done: (document: Slug) => void): Rechecks {
  const { journal, limits } = core;
  const size = Math.min(MOST_CLAIMS, Math.max(1, Math.floor(limits.commandEvents / CHECKS_OF_A_CLAIM)));
  /** Asked since the last change. A claim whose source text is not at hand stays without a result, and is not asked for ever. */
  const asked = new Map<Slug, Set<Ulid>>();

  const follow = createFollowUp(core, "recheck", async (document) => {
    const before = asked.get(document) ?? new Set();
    const left = journal.read((state) => { const view = viewOf(state, document); return view ? lapsed(view) : []; }).filter((claim) => !before.has(claim));
    if (left.length === 0) {
      if (asked.delete(document)) done(document);
      return false;
    }
    const only = new Set(left.slice(0, size));
    asked.set(document, new Set([...before, ...only]));
    await journal.record((tx) => {
      const session = activeHead(tx.of(sessionsState), document)?.id;
      if (session !== undefined) recheckClaims(tx.kernel, { session, only });
    });
    return true;
  });
  function wake(): void {
    asked.clear();
    follow(journal.read((state) => [...state.of(documentState).documents.keys()]));
  }
  journal.follow((events) => { if (events.some(changesInputs)) wake(); });
  return { wake };
}

const changesInputs = ({ type }: LedgerEvent): boolean => type === "glossary.updated" || type === "session.started" || type === "document.branch_selected";

/** The active branch of a document, without its texts. */
export function viewOf(state: State, document: Slug): DocumentView | undefined {
  const head = activeHead(state.of(sessionsState), document);
  return head?.started && new DocumentView(state.of(documentState), head.id, () => undefined);
}
