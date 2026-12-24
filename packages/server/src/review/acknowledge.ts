// SPDX-License-Identifier: AGPL-3.0-only

// Accepting an obligation of a release instead of meeting it. The gate says what stands in the way (RELEASE); here the
// person accepts exactly one of these findings, with every number in it.

import { headOf, sessionsState } from "@keraia/host";
import type { Projection } from "@keraia/kernel/core";
import { isAcceptable } from "@keraia/kernel/release";
import type { Actor, LedgerEvent, Sha256, Ulid } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { Acknowledgement } from "../contract/index.ts";
import { type Transaction, obligationBasis } from "../ports/index.ts";
import { viewOf } from "./rechecks.ts";

interface Gate { gated?: LedgerEvent<"release.gated">; signed?: true; readonly accepted: Set<Sha256> }

const gates: Projection<Map<Ulid, Gate>> = {
  init: () => new Map(),
  on: {
    "release.started": (state, { data: { release } }) => { if (!state.has(release)) state.set(release, { accepted: new Set() }); },
    "release.gated": (state, event) => { const gate = state.get(event.data.release); if (gate) gate.gated = event; },
    "release.signed": (state, { data: { release } }) => { const gate = state.get(release); if (gate) gate.signed = true; },
    "human.decided": (state, { data }) => { if (data.decision === "acknowledge") state.get(data.release)?.accepted.add(obligationBasis(data.obligation)); },
  },
};

export function acknowledge(tx: Transaction, { release, basis, reason }: Acknowledgement, actor: Actor): void {
  const gate = tx.of(gates).get(release);
  if (!gate) throw refuse("not_found");
  if (gate.accepted.has(basis)) throw refuse("decision_conflict", { conflicts: [{ index: 0, code: "already_decided" }] });
  const obligation = gate.gated?.data.obligations.find((found) => obligationBasis(found) === basis);
  // The gate ran again and found something else, for example a lower catch rate (REVIEW-10).
  if (!obligation) throw refuse("decision_conflict", { conflicts: [{ index: 0, code: "basis_changed" }] });
  if (gate.signed || !isAcceptable(obligation, viewOf(tx, gate.gated!.data.document)!.policy)) throw refuse("decision_not_allowed");
  // At the head of the branch of the gate. That session may have a next one by now, and nothing after its beginning is in the history.
  const { id: session } = headOf(tx.of(sessionsState), gate.gated!.session!);
  tx.append({ type: "human.decided", actor, session, data: { decision: "acknowledge", release, obligation, reason } });
}
