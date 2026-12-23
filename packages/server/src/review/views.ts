// SPDX-License-Identifier: AGPL-3.0-only

// What the commands of REVIEW answer: the shapes that READ gives, made from what is known at the commit. A test compares
// both, because a basis or a label that differs would refuse the next decision of the person who got it.

import { type ClaimModel, type ClaimVersion, type ReadText, documentModel } from "@keraia/kernel/document";
import type { Actor, LedgerEvent } from "@keraia/schema";
import type { Actor as ActorView, ClaimState, ClaimSummary, DecisionView, RenderSegment } from "../contract/index.ts";
import { displayText, kernelMark } from "../text.ts";
import type { DocumentLook, Found } from "./look.ts";

export interface Reading {
  readonly text: ReadText;
  /** The last event of the part of the ledger that was accepted from elsewhere, or -1. */
  readonly received: number;
}

const tookOut = ({ doc, status: { claim, version } }: Found): boolean =>
  doc.rules.decision(version)?.data.decision === "retract" || doc.view.state.claimEvents.get(doc.slug)?.some((event) => event.type === "claim.retracted" && event.data.claim === claim.id && event.data.reason === "human") === true;

export function claimState(found: Found): ClaimState {
  const { doc, status } = found;
  const { claim, version, result, flags } = status;
  const isGone = result.label === "none";
  const by = isGone ? (tookOut(found) ? "H" : "D") : result.by;
  return {
    claim: claim.id, version: version.version, handle: claim.handle ?? "c:00000", kind: version.content.kind, state: isGone ? "retracted" : claim.state,
    // A claim without a label is shown as the weakest there is.
    label: result.label === "none" ? "rejected" : result.label, ...(by && { by }), ...(result.reason && { reason: result.reason }),
    ...(result.label === "pending" && { missing: [...new Set(result.missing)] }),
    flags, basis: doc.rules.basis(status),
  };
}

export function decisionView({ id, ts, seq, actor, data }: LedgerEvent<"human.decided">, { text, received }: Reading): DecisionView {
  if (actor.kind !== "human" || !("claim" in data)) throw new Error("no decision of a person on a claim");
  const comment = data.comment && text(data.comment);
  return {
    event: id, decision: data.decision, at: ts,
    by: { username: displayText(actor.username), ...(actor.display !== undefined && { display: displayText(actor.display) }) },
    ...(data.decision === "override" && { check: data.check, source: data.source }), ...("against" in data && { against: data.against }), ...("origins" in data && { origins: data.origins }),
    ...("reason" in data && { reason: displayText(data.reason) }), ...(comment !== undefined && { comment: displayText(comment) }), ...(seq <= received && { received: true }),
  };
}

const actorView = (actor: Actor): ActorView => JSON.parse(JSON.stringify(actor), (_, value: unknown) => (typeof value === "string" ? displayText(value) : value)) as ActorView;

export function claimSummary(found: Found, reading: Reading): ClaimSummary {
  const { doc, status: { claim, version } } = found;
  const state = claimState(found);
  const decision = doc.rules.decision(version);
  return {
    ...state, document: doc.slug, section: claim.section, slot: claim.slot, paragraph: claim.paragraph, ord: claim.ord, segments: segmentsOf(doc, version, state),
    author: actorView(version.author), decision: decision ? decisionView(decision, reading) : null,
  };
}

/** A claim that is part of the document, in the pieces of the kernel and with its label behind them. */
function segmentsOf({ view }: DocumentLook, version: ClaimVersion, { label, by }: ClaimState): RenderSegment[] {
  const model = documentModel(view).sections.flatMap(({ heading, paragraphs }) => [heading, ...paragraphs.flat()]).find(({ claim }) => claim === version.claim);
  const evidence = new Map(version.content.evidence.map((item) => [item.id, item]));
  const isAnchored = view.checksOf(version, "D-ANCHOR").at(-1)?.data.verdict === "pass";
  const segments = (model?.runs ?? [{ t: "text", text: version.content.cm }] satisfies ClaimModel["runs"]).flatMap((run): RenderSegment[] => {
    switch (run.t) {
      case "text": return [{ style: "model_text", text: displayText(run.text) }];
      case "query": return [{ style: "query", text: displayText(run.text) }];
      case "kernel": return [{ style: "absence", text: displayText(run.text) }];
      case "quote": case "value": {
        if (isAnchored) return [{ style: run.t, text: displayText(run.text), evidence: run.evidence }];
        // Words that are not in the source are words of the author, whatever the line calls them.
        const anchor = evidence.get(run.evidence)?.anchor;
        return [{ style: "model_text", text: displayText(!anchor ? "" : "exact" in anchor ? anchor.exact : `${anchor.start} … ${anchor.end}`) }];
      }
      case "cite": return run.sources.map((source) => ({
        style: "cite" as const, text: displayText(`[${view.state.bibkeys.get(source) ?? source}]`),
        evidence: run.evidence.find((id) => view.fragment(evidence.get(id)!.fragment)?.source === source) ?? run.evidence[0]!,
      }));
    }
  });
  if (version.slot === "heading" && label === "authorial") return segments;
  return [...segments, { style: "status", text: kernelMark(`${label.replace("_", " ")}${by ? ` [${by}]` : ""}`) }];
}
