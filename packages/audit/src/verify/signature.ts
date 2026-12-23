// SPDX-License-Identifier: AGPL-3.0-only

// The step `release` (docs/bundle-format.md, 8.2 to 8.6): the gate is passed again with the functions the server passed it with.

import type { BundleHead, FINDINGS, LedgerEvent, Obligation, ReleaseStatement } from "@keraia/schema";
import type { Pace } from "../bundle/limits.ts";
import { type Projection, foldEvents, hashJson, jcs } from "@keraia/kernel/core";
import { DocumentView, documentModel, documentState, labelsOf } from "@keraia/kernel/document";
import { type Findings, tryTo } from "./findings.ts";
import { type ReleaseInput, nextSample, releaseObligations, releaseStatement } from "@keraia/kernel/release";
import type { Texts } from "./texts.ts";

type Code = (typeof FINDINGS)["release"][number];

const CODES: Partial<Record<Obligation["code"], Code>> = {
  pending_check: "unresolved_claim", unverified_claim: "unresolved_claim", unsigned_inference: "unsigned_claim", unsigned_digits: "unsigned_claim", unsigned_authorial: "unsigned_claim", unsigned_absence: "unsigned_claim", disputed_quote: "unsigned_claim", document_empty: "unresolved_claim",
  unsigned_plan: "plan_not_signed",
  audit_missing: "audit_missing", sample_unreviewed: "sample_unreviewed", weak_auditor: "weak_auditor", same_family_auditor: "same_family_auditor", flag_unresolved: "flag_unresolved", check_inconclusive: "flag_unresolved",
  retraction_unchecked: "retraction_unchecked", sandbox_missing: "sandbox_missing",
} satisfies Record<Exclude<Obligation["code"], "build_not_deterministic">, Code>;
const DAY = 24 * 3_600_000;

/** Everything before a position. A projection is folded once for all who ask. */
export function before(events: readonly LedgerEvent[], seq: number): ReleaseInput["of"] {
  const [earlier, folded] = [events.filter((event) => event.seq < seq), new Map<unknown, unknown>()];
  return <S extends object>(projection: Projection<S>) => {
    if (!folded.has(projection)) folded.set(projection, foldEvents(earlier, projection));
    return folded.get(projection) as S;
  };
}

export async function checkRelease(events: readonly LedgerEvent[], head: Extract<BundleHead, { profile: "release" }>, texts: Texts, findings: Findings, pace: Pace): Promise<void> {
  const add = (code: Code, seq: number, detail?: string, where: Pick<Obligation, "claim" | "source"> = {}) => findings.add("release", code, { seq, ...(where.claim && { claim: where.claim }), ...(where.source && { source: where.source }), ...(detail && { detail }) });
  const { id: release } = head.release;
  const ofRelease = <T extends "release.gated" | "release.sampled" | "release.signed">(type: T) => events.filter((event) => event.type === type && (event.data as { release: string }).release === release) as LedgerEvent<T>[];
  const signatures = ofRelease("release.signed");
  const signed = signatures.at(-1)!;
  for (const { seq } of signatures.slice(1)) add("signed_twice", seq, "a release is signed once");
  if (signed.actor.kind !== "human") add("not_signed_by_person", signed.seq, `signed by the ${signed.actor.kind}`);

  const gate = ofRelease("release.gated").findLast(({ seq }) => seq < signed.seq);
  if (!gate) return add("gate_not_ready", signed.seq, "nobody looked at the conditions before the signature");
  if (gate.data.outcome !== "ready" || gate.data.obligations.length > 0) add("gate_not_ready", gate.seq, `the last gate was ${gate.data.outcome}, with ${gate.data.obligations.length} open conditions`);
  const age = Date.parse(signed.ts) - Date.parse(gate.ts);
  if (!(age >= 0 && age <= DAY)) add("gate_expired", signed.seq, `the signature is ${(age / 3_600_000).toFixed(1)} hours younger than the gate`);
  const built = events.findLast((event) => event.type === "document.built" && event.seq < gate.seq && event.data.build === signed.data.build) as LedgerEvent<"document.built"> | undefined;
  if (gate.data.ir !== signed.data.ir || gate.data.build !== signed.data.build || built?.data.ir.sha256 !== signed.data.ir || built.data.profile !== "release") add("gate_of_other_build", signed.seq, "the signature, the gate and the build are not about the same document");

  const input = (event: LedgerEvent, at: string): ReleaseInput => ({ of: before(events, event.seq), read: texts.text, branch: head.document.branch, release, at });
  const [atGate, atSignature] = [input(gate, gate.ts), input(signed, gate.ts)];
  const broken = (code: Code, seq: number) => (detail: string) => add(code, seq, detail);
  tryTo(() => { if (contentOf(atGate) !== contentOf(atSignature)) add("changed_after_gate", signed.seq, "the document, a label or a decision changed between the gate and the signature"); }, broken("changed_after_gate", signed.seq));
  await pace.step();

  tryTo(() => {
    const accepted = events.flatMap(({ type, seq, data }) => (type === "human.decided" && data.decision === "acknowledge" && data.release === release && seq < gate.seq ? [data.obligation] : []));
    for (const obligation of releaseObligations(atSignature)) {
      const { code, claim, source, reason, flag, check, count } = obligation;
      // A draw that was never made leaves nothing that a person could have looked at.
      const finding = code === "sample_unreviewed" && !claim ? "sample_differs" : CODES[code] ?? "gate_not_ready";
      const isOfAnother = accepted.some((other) => other.code === code && hashJson([other.claim ?? null, other.source ?? null, other.flag ?? null, other.check ?? null]) === hashJson([claim ?? null, source ?? null, flag ?? null, check ?? null]));
      add(isOfAnother ? "acknowledgement_not_valid" : finding, signed.seq, [code, reason, flag, check, count && `${count} cases`].filter(Boolean).join(", "), obligation);
    }
  }, broken("gate_not_ready", signed.seq));
  await pace.step();

  for (const event of ofRelease("release.sampled")) {
    // Whether a registry has been silent too long depends on the time of the gate, and that was a moment after the draw.
    tryTo(() => { if (![event.ts, gate.ts].some((at) => jcs(nextSample(input(event, at))) === jcs(event.data))) add("sample_differs", event.seq, "the ledger gives another draw"); }, broken("sample_differs", event.seq));
    await pace.step();
  }
  tryTo(() => {
    const [derived, stated] = [releaseStatement(atSignature), signed.data.statement].map(asSets) as [Record<string, string>, Record<string, string>];
    const wrong = Object.keys({ ...derived, ...stated }).filter((list) => derived[list] !== stated[list]);
    if (wrong.length > 0) add("statement_differs", signed.seq, `not what the ledger gives: ${wrong.join(", ")}`);
  }, broken("statement_differs", signed.seq));
}

/** The order of a list says nothing. */
const asSets = (statement: ReleaseStatement): Record<string, string> =>
  Object.fromEntries(Object.entries(statement).map(([name, list]) => [name, Array.isArray(list) ? [...list].map((entry) => jcs(entry)).sort().join("\n") : jcs(list)]));

/** Everything a person sees before he signs. */
function contentOf(input: ReleaseInput): string {
  const { ir, statuses } = documentModel(new DocumentView(input.of(documentState), input.branch, input.read));
  return hashJson([ir, labelsOf(ir, statuses), asSets(releaseStatement(input))]);
}
