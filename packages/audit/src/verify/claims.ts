// SPDX-License-Identifier: AGPL-3.0-only

// Claims, decisions and builds of a history, computed again from what stood before them (annexes A and C).

import type { ClaimRef, Handle, LedgerEvent, Sha256 } from "@keraia/schema";
import type { Pace } from "../bundle/limits.ts";
import { hashJson, jcs } from "@keraia/kernel/core";
import { deriveClaim, spanProblem } from "@keraia/kernel/document";
import { DocumentView, type DocumentState, auditorVerdicts, documentState, replay } from "@keraia/kernel/document";
import { contentOf } from "@keraia/kernel/document";
import { checkBuild } from "./builds.ts";
import { type Findings, tryTo } from "./findings.ts";
import type { Texts } from "./texts.ts";

type ClaimEvent = LedgerEvent<"claim.asserted" | "claim.revised">;

/** Applies one event to the state from which claims are seen. */
export const foldInto = (state: DocumentState, event: LedgerEvent): void => (documentState.on[event.type] as ((state: DocumentState, event: LedgerEvent) => void) | undefined)?.(state, event);

/** Every claim version, decision and build, in the order of the ledger. Of each handle there is only the first target. */
export async function checkHistory(usable: readonly LedgerEvent[], texts: Texts, findings: Findings, pace: Pace, onProgress: (done: number, total: number) => void): Promise<DocumentState> {
  const state = documentState.init();
  const versions = new Map<Sha256, ClaimRef>();
  for (const [i, event] of usable.entries()) {
    if (event.type === "claim.asserted" || event.type === "claim.revised") {
      versions.set(event.hash, { claim: event.data.claim, version: event.data.version });
      if (event.session !== undefined) compareContent(new DocumentView(state, event.session, texts.text), event as ClaimEvent, findings);
    }
    if (event.type === "fragments.segmented") compareSelectors(state, event, texts, findings);
    if (event.type === "human.decided") checkDecision(state, event, versions, usable, texts, findings);
    if (event.type === "document.built") checkBuild(state, event, texts, findings);
    foldInto(state, event);
    if (i % 20 === 0) onProgress(i, 2 * usable.length);
    await pace.step();
  }
  // The checks of claims and the tables of fragments. Builds have been looked at above.
  for (const { seq, what, result, claim, code, detail } of replay(usable.filter(({ type }) => type !== "document.built"), texts.text)) {
    const where = { seq, ...(claim && { claim }), detail: [code, detail].filter(Boolean).join(": ") };
    if (result === "different") findings.add("claims", what === "fragments" ? "fragments_differ" : "check_differs", where);
    if (result === "open") findings.add("claims", "text_missing", where);
    if (result === "other_algorithm") findings.add("claims", "other_algorithm", where);
    onProgress(usable.length + seq, 2 * usable.length);
    await pace.step();
  }
  return state;
}

/** One handle stands for one thing. The kernel never issues it for another one, and nothing could be read with such a ledger. */
export function withOneTarget(events: readonly LedgerEvent[], findings: Findings): LedgerEvent[] {
  const targets = new Map<Handle, string>();
  return events.filter(({ type, seq, data }) => {
    if (type !== "handle.issued") return true;
    const target = jcs(data.target);
    const known = targets.get(data.handle) ?? target;
    targets.set(data.handle, known);
    if (known !== target) findings.add("claims", "content_differs", { seq, detail: `${data.handle} already stands for something else` });
    return known === target;
  });
}

/** A.3: what a claim consists of follows from its line, the handles and the texts. */
function compareContent(view: DocumentView, event: ClaimEvent, findings: Findings): void {
  const { seq, data } = event;
  const { claim, version } = data;
  const differs = (detail: string) => findings.add("claims", "content_differs", { seq, claim: { claim, version }, detail });
  const known = view.claims.get(claim);
  // A claim that is made twice would take over what was decided about the first one.
  if (event.type === "claim.asserted" ? known : known && (known.state === "retracted" || version !== known.current.version + 1)) return differs("no version that follows the ones before it");
  const slot = event.type === "claim.asserted" ? event.data.slot : known?.slot ?? "body";
  const ids = data.evidence.map(({ id }) => id);
  tryTo(() => {
    const { content, refusals, anchors } = deriveClaim(view, data.cm, seq, slot, () => ids.shift() ?? claim);
    if (!content) return differs(refusals.map(({ detail }) => detail).join(" "));
    // Without the text nobody can say where the words stand. That they agree with the anchor and the fragment can be seen.
    const isOpen = [...anchors.values()].some(({ reason }) => reason === "text_unavailable");
    const evidence = content.evidence.map((one, i) => {
      const recorded = data.evidence[i];
      if (anchors.get(one.id)?.reason !== "text_unavailable" || !recorded || spanProblem(view, recorded, data.kind)) return one;
      return { ...one, ...(recorded.span && { span: recorded.span }), ...(recorded.quote !== undefined && { quote: recorded.quote }) };
    });
    const [derived, stated] = [{ ...content, evidence }, contentOf(data)] as [Record<string, unknown>, Record<string, unknown>];
    const wrong = Object.keys({ ...derived, ...stated }).filter((key) => jcs(derived[key] ?? null) !== jcs(stated[key] ?? null));
    if (wrong.length > 0) return differs(`not what the line gives: ${wrong.join(", ")}`);
    if (isOpen) findings.add("claims", "text_missing", { seq, claim: { claim, version }, detail: "the words cannot be compared with the source, because its text is not here" });
  }, differs);
}

/** A.7: the words of each fragment and 32 characters around it. */
function compareSelectors(state: DocumentState, { seq, data }: LedgerEvent<"fragments.segmented">, texts: Texts, findings: Findings): void {
  const refs = state.texts.get(data.text);
  if (!refs) return;
  tryTo(() => {
    const text = texts.text(refs.text);
    if (text === undefined) return;
    const chars = [...text];
    const cut = (from: number, to: number) => chars.slice(Math.max(0, from), to).join("");
    const selectors = data.fragments.map(({ start, end }) => ({ exact: cut(start, end), prefix: cut(start - 32, start), suffix: cut(end, end + 32) }));
    if (hashJson(selectors) !== data.selectors.sha256) findings.add("claims", "selector_differs", { seq, detail: "the selectors are not those of the text" });
    else texts.repeated.add(data.selectors.sha256);
  }, (detail) => findings.add("claims", "selector_differs", { seq, detail }));
}

/** What a person decided about a claim counts only for the version he had before him (A.9, A.10). */
function checkDecision(state: DocumentState, event: LedgerEvent<"human.decided">, versions: ReadonlyMap<Sha256, ClaimRef>, events: readonly LedgerEvent[], texts: Texts, findings: Findings): void {
  const { seq, actor, session, data } = event;
  const invalid = (detail: string, claim?: ClaimRef) => findings.add("labels", "decision_not_valid", { seq, ...(claim && { claim }), detail });
  if (!("claim" in data)) { if (actor.kind !== "human") invalid("the decision is not one of a person"); return; }
  const claim = { claim: data.claim, version: data.version };
  if (actor.kind !== "human") return invalid("the decision is not one of a person", claim);
  const named = versions.get(data.on);
  if (!named || jcs(named) !== jcs(claim)) return invalid("the decision names the event of another version", claim);
  if (data.decision === "override" && !wasObserved(events, seq, data)) return invalid(`no check of ${data.source} had this result`, claim);
  if (data.decision !== "sign") return;
  const place = session ?? events.findLast((other) => other.seq < seq && (other.type === "claim.asserted" || other.type === "claim.revised") && other.hash === data.on)?.session;
  if (place === undefined || !state.sessions.has(place)) return;
  const view = new DocumentView(state, place, texts.text);
  const version = view.claims.get(data.claim)?.versions.find(({ hash }) => hash === data.on);
  const verdict = version && auditorVerdicts(view)(version)?.event.data;
  const contradicted = verdict?.verdict === "fail" ? verdict.check : undefined;
  const against = "against" in data ? data.against : undefined;
  if (against !== contradicted) invalid(against === undefined ? "the auditor had rejected this claim, and the signature does not say so" : "the signature contradicts a verdict that does not count", claim);
}

function wasObserved(events: readonly LedgerEvent[], before: number, { source, check, observed }: Extract<LedgerEvent<"human.decided">["data"], { decision: "override" }>): boolean {
  // The result may stand under a name that the work had before it was merged into another one.
  const names = new Set<string>([source]);
  const merges = events.flatMap(({ type, seq, data }) => (type === "source.merged" && seq < before ? [data] : []));
  for (const name of names) for (const { from, into } of merges) if (into === name) names.add(from);
  return events.some(({ type, seq, actor, data }) => type === "check.recorded" && seq < before && actor.kind === "kernel" && data.code === check && "source" in data.target && names.has(data.target.source)
    && data.verdict === observed.verdict && ("reason" in data ? data.reason : undefined) === observed.reason);
}
