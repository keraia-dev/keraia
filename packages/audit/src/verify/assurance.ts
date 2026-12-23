// SPDX-License-Identifier: AGPL-3.0-only

// What a result says about each promise (docs/bundle-format.md, 9.5).

import { type Assurance, type BundleHead, VERIFY_STEPS, type VerifyReport, type VerifyStep } from "@keraia/schema";

const RESTS_ON: Readonly<Record<string, readonly VerifyStep[]>> = {
  G1: ["container", "manifest", "chain", "redaction", "blobs", "registries", "claims", "document"],
  G2: ["chain", "blobs", "claims"],
  G3: ["chain", "redaction", "labels", "statistics"],
  G4: ["chain", "claims", "labels", "document", "release"],
  G5: VERIFY_STEPS.filter((step) => step !== "input" && step !== "online"),
  G6: ["registries", "claims", "labels", "document", "report"],
};
/** These are about documents. */
const OF_DOCUMENTS = new Set(["G1", "G2", "G3", "G4"]);

export function assuranceOf(head: BundleHead, steps: VerifyReport["steps"]): Assurance[] {
  const outcomes = new Map(steps.map(({ step, outcome }) => [step, outcome]));
  return head.guarantees.entries.filter(({ id, kind }) => kind === "claim" && !(head.profile === "check-bib" && OF_DOCUMENTS.has(id))).map(({ id }): Assurance => {
    const on = RESTS_ON[id];
    if (!on) return { id, status: "unknown", because: [] };
    const has = (...wanted: string[]) => on.filter((step) => wanted.includes(outcomes.get(step)!));
    const because = has("failed", "consistency_only", "not_checked");
    return { id, status: has("failed").length > 0 ? "broken" : has("not_checked").length === on.length ? "not_checked" : because.length > 0 ? "consistency" : "full", because };
  });
}
