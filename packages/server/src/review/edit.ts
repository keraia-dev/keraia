// SPDX-License-Identifier: AGPL-3.0-only

// A person writes a claim anew. The text goes through the same checks as that of the agent; only the rules against trying
// one wording after another bind the agent alone (REVIEW-11). It begins without a verdict and without a decision.

import { REQUIRED_CHECKS, reviseClaim } from "@keraia/kernel/document";
import type { LedgerEvent } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { CommandHandler, Core } from "../ports/index.ts";
import { Look } from "./look.ts";
import { type Reading, claimState, claimSummary, decisionView } from "./views.ts";

/** A failure of these can be lifted by nobody. Digits in a statement of one's own are no failure: they need a signature. */
const BINDING: ReadonlySet<string> = new Set(Object.values(REQUIRED_CHECKS).flat().filter((code) => code !== "D-NUM-AUTHORIAL"));

export function editClaim({ steps, queries }: Pick<Core, "steps" | "queries">, reading: Reading): CommandHandler<"editClaim"> {
  return {
    prepare: () => steps.reach("decision.before_commit"),

    decide(tx, { params, body: { version, cm }, actor }) {
      const found = new Look(tx, queries.projection).claim(params.claim);
      if (!found) throw refuse("not_found");
      const { doc, status } = found;
      if (status.result.label === "none") throw refuse("claim_not_active", { current: claimState(found) });
      if (version !== status.version.version) throw refuse("version_conflict", { current: claimState(found) });
      // The same words are another statement if what they conclude from has changed: that is how a conclusion is renewed (REVIEW-04).
      const isSame = cm.trim() === status.version.content.cm.trim() && !status.premises.includes("revised");
      if (isSame) return { changed: false, body: { claim: claimSummary(found, reading), droppedDecision: null } };

      const { recorded, lines: [line] } = reviseClaim(tx.kernel, { session: doc.view.session, actor, claim: params.claim, body: cm });
      const failed = line!.problems.filter(({ code, verdict }) => !recorded || (verdict === "fail" && BINDING.has(code)));
      // Throwing takes back what the kernel has appended: the agent may leave a rejected line and mend it, a person is told at once.
      if (failed.length > 0) throw refuse("claim_checks_failed", { problems: failed.map(({ code, verdict, reason }) => ({ code, verdict, reason })) });
      return undefined;
    },

    answer(events, state, { params }) {
      const found = new Look(state, queries.projection).claim(params.claim);
      // Only for a repetition: a person has since selected a branch without this claim.
      if (!found) throw refuse("not_found");
      const { version } = events.find((event): event is LedgerEvent<"claim.revised"> => event.type === "claim.revised")!.data;
      const before = found.status.claim.versions.find((known) => known.version === version - 1);
      const dropped = before && found.doc.rules.decision(before);
      return { claim: claimSummary(found, reading), droppedDecision: dropped ? decisionView(dropped, reading) : null };
    },
  };
}
