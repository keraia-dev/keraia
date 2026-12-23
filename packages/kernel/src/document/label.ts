// SPDX-License-Identifier: AGPL-3.0-only

// The label of a claim, algorithm `label@1` (spec 6.8). A pure function of recorded results, decisions and policy.

import type { AccessLevel, CheckCode, CheckReason, ClaimKind, Label, SourceCheckCode, Verdict } from "@keraia/schema";
import { applicable } from "./checks.ts";

export const LABEL_VERSION = "label@1";

export interface Outcome { verdict: Verdict; reason?: CheckReason }

/** Invariants: nobody can lift a failure of these. */
export const BINDING_CHECKS = ["D-HANDLE", "D-READ-ORDER", "D-ANCHOR", "D-QUOTE-LEN", "D-EVIDENCE-SECTION", "D-NUM", "D-LINT-CITE", "D-LINT-QUOTE", "D-GLYPH", "D-KIND", "D-MOVE"] as const satisfies CheckCode[];

const requiredFor = (kind: ClaimKind): readonly CheckCode[] => [...applicable({ kind })];
/** Checks a version of a claim must have before it can have a label. A missing one is pending, never a pass. */
export const REQUIRED_CHECKS: Readonly<Record<ClaimKind, readonly CheckCode[]>> = {
  quote: requiredFor("quote"), paraphrase: requiredFor("paraphrase"), absence: requiredFor("absence"), inference: requiredFor("inference"), authorial: requiredFor("authorial"),
};

export interface SourceInput {
  access: AccessLevel;
  web: boolean;
  /** The snapshot is the registry's own record of the work, so it cannot belong to another one. */
  registry: boolean;
  checks: Partial<Record<SourceCheckCode, Outcome | undefined>>;
  /** Checks a person lifted for this version and this result. */
  overrides: readonly SourceCheckCode[];
}
/** Checks every source must have; for a web page there is no registry to ask. */
export const requiredSourceChecks = ({ web, registry }: Pick<SourceInput, "web" | "registry">): readonly SourceCheckCode[] => (web ? ["D-WEB-ID"] : registry ? ["D-ID", "D-RETRACT"] : ["D-ID", "D-RETRACT", "D-SNAPSHOT-ID"]);

/** `retracted`: the premise is gone. `revised`: its current version was recorded after the inference. */
export type PremiseState = Label | "pending" | "retracted" | "revised";

export interface LabelInput {
  kind: ClaimKind;
  retracted: boolean;
  checks: Partial<Record<CheckCode, Outcome>>;
  sources: readonly SourceInput[];
  premises: readonly PremiseState[];
  /** The last decision about exactly this version. */
  decision: "sign" | "reject" | "accept_unverified" | null;
  /** `none`: no auditor is configured, so no verdict will come. */
  auditor: "required" | "none";
  auditorVerdict: Outcome | null;
  allowAbstract: boolean;
}

export interface Labelled {
  /** `none`: a retracted claim is not part of the document. */
  label: Label | "pending" | "none";
  by?: "D" | "M" | "H";
  reason?: CheckReason;
  /** For `pending`: the checks without a result, or `premise`. */
  missing?: (CheckCode | "premise")[];
}

/** D-PREMISES: an inference is no better than what it rests on. */
export function premiseOutcome(premises: readonly PremiseState[]): Outcome {
  if (premises.includes("rejected")) return { verdict: "fail", reason: "premise_rejected" };
  if (premises.includes("retracted")) return { verdict: "fail", reason: "inactive_premise" };
  if (premises.includes("revised")) return { verdict: "fail", reason: "premise_revised" };
  return premises.every((premise) => premise === "verified") ? { verdict: "pass" } : { verdict: "inconclusive", reason: "premise_unverified" };
}

/**
 * Failures come first: nothing that is still missing could lift them, and a claim known to be wrong must not
 * be shown as one that waits. Then missing results, then the branch of the kind.
 */
export function label(input: LabelInput): Labelled {
  const { kind, checks, sources, premises, decision, auditorVerdict } = input;
  if (input.retracted) return { label: "none" };
  const rejected = (by: "D" | "M" | "H", { reason }: { reason?: CheckReason } = {}): Labelled => ({ label: "rejected", by, ...(reason && { reason }) });

  // 1. What nobody can lift, then what a person has decided.
  for (const code of BINDING_CHECKS) if (checks[code]?.verdict === "fail") return rejected("D", checks[code]);
  if (decision === "reject") return rejected("H");

  // 2. Sources. An override lifts one check, and only a result that exists.
  const open: Outcome[] = BINDING_CHECKS.flatMap((code) => (checks[code]?.verdict === "inconclusive" ? [checks[code]] : []));
  const missing: (CheckCode | "premise")[] = REQUIRED_CHECKS[kind].filter((code) => !checks[code]);
  for (const source of sources) {
    for (const [code, outcome] of Object.entries(source.checks) as [SourceCheckCode, Outcome | undefined][]) {
      if (!outcome || source.overrides.includes(code)) continue;
      if (outcome.verdict === "fail") return rejected("D", outcome);
      if (outcome.verdict === "inconclusive") open.push(outcome);
    }
    missing.push(...requiredSourceChecks(source).filter((code) => !source.checks[code]));
  }

  // 3. Premises.
  const premise = premiseOutcome(premises);
  if (kind === "inference") {
    if (premise.verdict === "fail") return rejected("D", premise);
    if (premises.length === 0 || premises.includes("pending")) missing.push("premise");
  }
  if ((kind === "quote" || kind === "paraphrase") && sources.length === 0) missing.push("D-ID");

  // 4. The branch of the kind.
  const poor = sources.some(({ access }) => access === "metadata") ? "metadata_only" : sources.some(({ access }) => access === "abstract") && !input.allowAbstract ? "abstract_only" : null;
  const unverified = (reason?: CheckReason): Labelled => ({ label: "unverified", ...(reason && { reason }) });
  let base: Labelled;
  if (kind === "authorial") base = { label: "authorial" };
  else if (open.length > 0) base = unverified(open[0]!.reason);
  else if (kind === "inference") base = premise.verdict !== "pass" ? unverified(premise.reason) : decision === "sign" ? { label: "verified", by: "H" } : unverified();
  else if (kind !== "paraphrase") base = { label: "verified", by: "D" };
  else if (poor) base = unverified(poor);
  else if (decision === "sign") base = { label: "verified", by: "H" };
  else if (auditorVerdict?.verdict === "fail") return rejected("M", auditorVerdict);
  else if (auditorVerdict) base = auditorVerdict.verdict === "pass" ? { label: "verified", by: "M" } : unverified(auditorVerdict.reason);
  else {
    if (input.auditor === "required") missing.push("M-SUPPORT-AUDIT");
    base = unverified();
  }

  if (missing.length > 0) return { label: "pending", missing };
  return base.label === "unverified" && decision === "accept_unverified" ? { label: "accepted_unverified" } : base;
}
