// SPDX-License-Identifier: AGPL-3.0-only

// Which paraphrases and quotations a verifier still has to judge. Everything follows from the ledger, so nothing is lost
// with the memory of a process (AUDIT-10), and nothing is asked that has a verdict in force (AUDIT-13).

import { type ClaimStatus, type ClaimVersion, type DocumentView, auditorVerdicts, firstVerdicts, isTechnical, labelClaims, questionOf } from "@keraia/kernel/document";
import { isSameModel } from "@keraia/providers";
import type { RoleBinding } from "@keraia/schema";
import type { State } from "../ports.ts";
import { type CheckEvent, verifyState } from "./facts.ts";
import { promptOf } from "./roles.ts";

type Kind = "paraphrase" | "quote";
/** Claims of a kind in the document that no check of class D rejects. */
const standing = (view: DocumentView, kind: Kind): ClaimStatus[] =>
  [...labelClaims(view).values()].filter(({ version, result }) => version.content.kind === kind && result.label !== "none" && !(result.label === "rejected" && result.by === "D"));

/** Those that no person rejects either. Of several that say the same on the same passages one is enough: its verdict counts for all. */
const open = (view: DocumentView, kind: Kind): ClaimVersion[] =>
  [...Map.groupBy(standing(view, kind).filter(({ result }) => !(result.label === "rejected" && result.by === "H")), ({ version }) => questionOf(view, version)).values()].map(([first]) => first!.version);

/** Whether nobody but a person can vouch for a claim, because too little of its source was read. A verdict could not change that. */
function isPoor(view: DocumentView, { content: { evidence } }: ClaimVersion): boolean {
  const access = evidence.map(({ fragment }) => view.fragment(fragment)?.facts.access);
  return access.some((read) => read === undefined || read === "metadata" || (read === "abstract" && !view.policy.support.allow_abstract_support));
}

/** Paraphrases whose label depends on the auditor. */
export const auditable = (view: DocumentView): ClaimVersion[] => open(view, "paraphrase").filter((version) => !isPoor(view, version));

/**
 * Quotations, whose words the kernel has compared. Whether their authors take them back beside the passage only a reader can
 * tell. A small model on this machine is shown the passage alone, so it is not asked.
 */
export const quotations = (view: DocumentView): ClaimVersion[] => (view.auditor.method === "llm" ? open(view, "quote") : []);

export interface Unaudited {
  /** Paraphrases without a verdict of the auditor in office, or with nothing but a technical failure. */
  missing: ClaimVersion[];
  /** Quotations of which the same is true. */
  unread: ClaimVersion[];
  /** Whether a pass waits for an audit that comes to its end (AUDIT-12). */
  unsettled: boolean;
}

export function unaudited(view: DocumentView): Unaudited {
  const verdictOn = auditorVerdicts(view);
  const isOpen = (version: ClaimVersion) => { const verdict = verdictOn(version); return !verdict || isTechnical(verdict.event); };
  const claims = auditable(view);
  // The label of a quotation waits for nobody, so only a paraphrase can be unsettled.
  return { missing: claims.filter(isOpen), unread: quotations(view).filter(isOpen), unsettled: claims.some((version) => !isOpen(version) && !verdictOn(version)!.settled) };
}

/** Whether a verdict comes from the checker that a session names, with the prompt of that session. */
export function isBy(binding: RoleBinding, prompt: string | undefined, { actor, data: { method } }: CheckEvent): boolean {
  switch (binding.method) {
    case "none": return false;
    case "llm": return actor.kind === "model" && actor.role === "checker" && actor.provider === binding.provider && isSameModel(binding.model, actor.model) && method?.prompt === prompt;
    case "minicheck": return actor.kind === "tool" && actor.name === binding.model && method?.revision === binding.revision && method.weights === binding.weights;
  }
}

/** The verdict of the present checker on a version, or its last technical failure. */
export function checkerVerdict(state: State, view: DocumentView, version: ClaimVersion): CheckEvent | undefined {
  const binding = state.of(verifyState).checkers.get(view.session)!;
  const prompt = binding.method === "llm" ? promptOf(view, "checker")?.sha256 : undefined;
  const verdicts = [...firstVerdicts(view.checksOf(version, "M-SUPPORT-CHECK").filter((event) => isBy(binding, prompt, event))).values()];
  return verdicts.find((event) => !isTechnical(event)) ?? verdicts.at(-1);
}

/**
 * Paraphrases the checker has to judge. Verdicts of the auditor and decisions about it play no part, because the agent
 * sees whether a claim was checked. `again`: also those for which only a technical failure is recorded.
 */
export function unchecked(state: State, view: DocumentView, { again }: { again: boolean }): ClaimVersion[] {
  if (state.of(verifyState).checkers.get(view.session)!.method === "none") return [];
  return standing(view, "paraphrase").filter(({ version }) => {
    const verdict = checkerVerdict(state, view, version);
    return !verdict || (again && isTechnical(verdict));
  }).map(({ version }) => version);
}
