// SPDX-License-Identifier: AGPL-3.0-only

// What a person decides on claims (README 4.3 and 6.4). A decision applies to exactly what the person saw, or not at all:
// everything is compared in the step that appends, and whatever differs by then is named and never adjusted. All decisions
// of a request are recorded together, or none.

import { queueState, verifyState } from "@keraia/host";
import type { LedgerEvent, NewEvent } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { Acknowledgement, Approval, ErrorDetails, Override, Refusal as Refusing } from "../contract/index.ts";
import type { CommandHandler, Core, SourceCheck, Transaction } from "../ports/index.ts";
import { acknowledge } from "./acknowledge.ts";
import { type Found, Look } from "./look.ts";
import { deliveryOf, requestRevisions } from "./requests.ts";
import { type Reading, claimState, decisionView } from "./views.ts";

type OnClaim = Approval | Refusing | Override;
type Decision = OnClaim | Acknowledgement;
type Decided = LedgerEvent<"human.decided">;
type Conflict = NonNullable<ErrorDetails["conflicts"]>[number];
type Field = NonNullable<ErrorDetails["fields"]>[number];
type Recorded = Extract<NewEvent, { type: "human.decided" }>["data"];

/** Yes to content, so each needs a look of its own (REVIEW-08). */
const ALONE: ReadonlySet<Decision["decision"]> = new Set<Decision["decision"]>(["sign", "accept_unverified", "acknowledge"]);

/** The decision that cannot share its request with the others, if there is one. */
function loner(decisions: readonly Decision[]): Decision["decision"] | undefined {
  if (decisions.length === 1) return undefined;
  const single = decisions.find(({ decision }) => ALONE.has(decision));
  if (single) return single.decision;
  const lifted = decisions.filter((decision): decision is Override => decision.decision === "override");
  const isOne = lifted.length === decisions.length && lifted.every(({ check, source }) => check === lifted[0]!.check && source === lifted[0]!.source);
  return lifted.length === 0 || isOne ? undefined : "override";
}

/** What no state of the ledger could make right. */
function misfits(tx: Transaction, decisions: readonly OnClaim[]): Field[] {
  const { items } = tx.of(queueState);
  const seen = new Set<string>();
  return decisions.flatMap((decision, index): Field[] => {
    const at = (field: string, problem: string): Field => ({ path: `/decisions/${index}/${field}`, problem });
    const fields: Field[] = [];
    if (seen.has(decision.claim)) fields.push(at("claim", "is decided twice in this request"));
    seen.add(decision.claim);
    if (decision.decision === "sign" || decision.decision === "accept_unverified") {
      const { against, origins, reason } = decision;
      if (against !== undefined && decision.decision !== "sign") fields.push(at("against", "belongs to a signature"));
      else if (against !== undefined && reason === undefined) fields.push(at("reason", "is missing: say why the verdict in `against` is wrong"));
      if (against === undefined && reason !== undefined) fields.push(at("reason", "goes with `against`; anything else is a `comment`"));
      if (origins !== undefined && (against !== undefined || decision.decision !== "sign")) fields.push(at("origins", "belongs to a signature under numbers of the author"));
    }
    if (decision.item !== undefined) {
      const about = items.get(decision.item);
      if (!about || (about.claim && (about.claim.claim !== decision.claim || about.claim.version !== decision.version))) fields.push(at("item", "is no item about this version of the claim"));
    }
    return fields;
  });
}

type Judged = { readonly conflict: Conflict } | { readonly forbidden: true } | { readonly found: Found; readonly data: Recorded };

/** Compares one decision with the claim as it is now. The order decides which difference a person hears of first: the coarsest. */
function judge(tx: Transaction, found: Found, decision: OnClaim, index: number, reading: Reading): Judged {
  const { doc, status } = found;
  const { version } = status;
  const conflict = (code: Conflict["code"], event?: Decided): Judged => ({ conflict: { index, code, current: claimState(found), ...(event && { decision: decisionView(event, reading) }) } });
  const inForce = doc.rules.decision(version);
  if (status.result.label === "none") return conflict("claim_not_active", inForce);
  if (decision.version !== version.version) return conflict("version_conflict");

  const isLifting = decision.decision === "override";
  const { needed, before } = isLifting ? slotOf(found, decision) : { needed: undefined, before: inForce };
  // Also when both chose the same: the second person has to see that somebody was there before (REVIEW-06).
  const stands = isLifting ? needed?.lifted === true : before !== undefined;
  if (stands && decision.replaces !== before?.id) return conflict("already_decided", before);
  // They want to replace something that is not there any more, so the screen shows another state.
  if (decision.replaces !== undefined && decision.replaces !== before?.id) return conflict("basis_changed");
  if ("basis" in decision && decision.basis !== doc.rules.basis(status)) return conflict("basis_changed");

  const common = {
    claim: version.claim, version: version.version, on: version.hash, ...(decision.item !== undefined && { item: decision.item }), ...(before && decision.replaces !== undefined && { replaces: before.hash }),
  };
  if (isLifting) {
    const seen = needed?.result?.data;
    if (!seen || seen.verdict === "pass") return { forbidden: true };
    const { check, source, reason } = decision;
    // It holds only while the check says the same (REVIEW-10).
    return { found, data: { decision: "override", ...common, check, source, observed: { verdict: seen.verdict, reason: seen.reason }, reason } };
  }

  const action = doc.rules.actions(status).find((action) => action.decision === decision.decision);
  if (decision.decision === "sign" && action && action.against !== decision.against) return conflict("against_mismatch");
  const origins = decision.decision === "sign" && decision.origins !== undefined ? [...decision.origins].sort() : [];
  if (decision.decision === "sign" && action && (action.origins ?? []).join() !== origins.join()) return conflict("origins_mismatch");
  if (!action) return { forbidden: true };
  const said = { ...common, ...(decision.comment !== undefined && { comment: tx.kernel.blobs.put(decision.comment, { class: "chat" }) }) };
  if (decision.decision === "sign" && decision.against !== undefined) return { found, data: { decision: "sign", ...said, against: decision.against, reason: decision.reason! } };
  if (decision.decision === "sign" && origins.length > 0) return { found, data: { decision: "sign", ...said, origins } };
  return { found, data: { decision: decision.decision, ...said } };
}

/** An override has a slot of its own for each check and source. */
function slotOf({ doc, status: { version } }: Found, { check, source }: Override): { needed: SourceCheck | undefined; before: Decided | undefined } {
  const same = doc.rules.sources(version).filter((need) => need.code === check && need.source === source);
  return {
    needed: same.find(({ lifted, result }) => !lifted && result && result.data.verdict !== "pass") ?? same.find(({ lifted }) => lifted) ?? same[0],
    before: doc.view.decisionsOn(version).findLast(({ data }) => data.decision === "override" && data.check === check && data.source === source),
  };
}

export function recordDecisions({ steps, queries }: Pick<Core, "steps" | "queries">, reading: Reading): CommandHandler<"recordDecisions"> {
  return {
    prepare: () => steps.reach("decision.before_commit"),

    decide(tx, { body, actor }) {
      const decisions: readonly Decision[] = body.decisions;
      const alone = loner(decisions);
      if (alone !== undefined) throw refuse("single_decision_required", { decision: alone });
      const [first] = decisions;
      if (first?.decision === "acknowledge") return acknowledge(tx, first, actor);

      const onClaims = decisions as readonly OnClaim[];
      const fields = misfits(tx, onClaims);
      if (fields.length > 0) throw refuse("invalid_request", { fields });
      const look = new Look(tx, queries.projection);
      const found = onClaims.map(({ claim }) => look.claim(claim));
      if (found.includes(undefined)) throw refuse("not_found");
      const judged = onClaims.map((decision, index) => judge(tx, found[index]!, decision, index, reading));
      const conflicts = judged.flatMap((result) => ("conflict" in result ? [result.conflict] : []));
      if (conflicts.length > 0) throw refuse("decision_conflict", { conflicts });

      const { docs } = tx.of(verifyState);
      for (const result of judged) {
        if (!("data" in result)) throw refuse("decision_not_allowed");
        const { found: { doc, status }, data } = result;
        // Without a session, so it holds on every branch that has this very version. But what stands under a title is another
        // text on another branch, and the signature covers it, too.
        const covers = data.decision === "sign" && status.version.slot === "heading" ? { session: doc.view.session } : { doc: docs.get(doc.slug)! };
        tx.append({ type: "human.decided", actor, ...covers, data });
        // For good: without it a new version by the agent would bring the claim back.
        if (data.decision === "retract") tx.append({ type: "claim.retracted", actor, session: doc.view.session, data: { claim: status.version.claim, version: status.version.version, reason: "human" } });
      }
      requestRevisions(tx, onClaims.flatMap(({ decision }, index) => (decision === "request_revision" ? [found[index]!] : [])));
      return undefined;
    },

    answer(events, state) {
      const made = events.filter((event): event is Decided => event.type === "human.decided");
      const delivery = deliveryOf(state, events);
      return {
        results: made.map(({ id, data }) => ({ event: id, decision: data.decision, ...("claim" in data && { claim: data.claim, version: data.version }) })),
        ...(delivery && { delivery }),
      };
    },
  };
}
