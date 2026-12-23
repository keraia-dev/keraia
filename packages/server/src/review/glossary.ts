// SPDX-License-Identifier: AGPL-3.0-only

// Terms with digits that are names, such as GPT-4. Each spares a number its check, so only a person adds them, and a change
// counts from its place in the ledger on: every claim whose numbers were compared with the old terms is checked again.

import type { Projection } from "@keraia/kernel/core";
import { documentState, labelClaims } from "@keraia/kernel/document";
import { refuse } from "../codes.ts";
import type { Affected } from "../contract/index.ts";
import { LIMITS, type Limits } from "../limits.ts";
import type { CommandBody, CommandHandler, State } from "../ports/index.ts";
import { displayText } from "../text.ts";
import { lapsed, viewOf } from "./rechecks.ts";

interface Glossary {
  policy: readonly string[];
  /** Changes by a person, in the order of the ledger. */
  changes: { added: readonly string[]; removed: readonly string[] }[];
}

const glossary: Projection<Glossary> = {
  init: () => ({ policy: [], changes: [] }),
  on: {
    "policy.recorded": (state, { data }) => { state.policy = data.policy.numbers.glossary; },
    "glossary.updated": (state, { actor, data }) => { if (actor.kind === "human") state.changes.push(data); },
  },
};

/**
 * The terms in force, once by the present policy and once for each document. They differ while a session goes on under the
 * policy it began with: a term that has left the settings still spares its numbers there. The rule is that of the kernel.
 */
function inForce(state: State): Set<string>[] {
  const { policy, changes } = state.of(glossary);
  // Without a letter it is no name, and spares nothing.
  const terms = new Set(policy.filter((term) => /\p{L}/u.test(term)));
  for (const { added, removed } of changes) {
    for (const term of added) terms.add(term);
    for (const term of removed) terms.delete(term);
  }
  return [terms, ...[...state.of(documentState).documents.keys()].flatMap((document) => viewOf(state, document) ?? []).map((view) => new Set(view.glossary))];
}

export function glossaryHandler({ affectedClaims }: Pick<Limits, "affectedClaims">): CommandHandler<"changeGlossary"> {
  const bodyOf = (state: State, affected: Affected): CommandBody<"changeGlossary"> => ({ glossary: [...new Set(inForce(state).flatMap((terms) => [...terms]))].map(displayText), affected });

  /** Claims that wait for a check. Right after the change these are all it concerns. */
  function waiting(state: State): Affected {
    const claims = [...state.of(documentState).documents.keys()].flatMap((document): Affected["claims"] => {
      const view = viewOf(state, document);
      if (!view) return [];
      const statuses = labelClaims(view);
      return lapsed(view).flatMap((id) => {
        const { version, result: { label, by } } = statuses.get(id)!;
        return label === "none" ? [] : [{ claim: id, version: version.version, document, label, ...(by && { by }) }];
      });
    });
    return { claims: claims.slice(0, affectedClaims), more: claims.length > affectedClaims };
  }

  return {
    decide(tx, { body: { add = [], remove = [] }, actor }) {
      const bare = add.findIndex((term) => !/\p{L}/u.test(term));
      if (bare !== -1) throw refuse("invalid_request", { fields: [{ path: `/add/${bare}`, problem: "needs a letter, or it would spare every such number its check" }] });
      const both = add.find((term) => remove.includes(term));
      if (both !== undefined) throw refuse("invalid_request", { fields: [{ path: "/remove", problem: "names a term that is also in `add`" }] });
      const places = inForce(tx);
      const added = add.filter((term) => places.some((terms) => !terms.has(term)));
      const removed = remove.filter((term) => places.some((terms) => terms.has(term)));
      if (added.length + removed.length === 0) return { changed: false, body: bodyOf(tx, { claims: [], more: false }) };
      return tx.append({ type: "glossary.updated", actor, data: { added, removed } });
    },
    answer: (_events, state) => bodyOf(state, waiting(state)),
  };
}

/** With the limits of the contract. */
export const changeGlossary = glossaryHandler(LIMITS);
