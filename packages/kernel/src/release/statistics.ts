// SPDX-License-Identifier: AGPL-3.0-only

// How much an auditor notices, and how many errors a sample leaves room for (bundle format 8.1 and 8.7). The report,
// the verifier and the gate of a release have to give the same digits, so the formulas stand here once.

import type { Actor, LedgerEvent, Probability, ResidualError, Ulid } from "@keraia/schema";
import { jcs } from "../core/index.ts";
import { type DocumentView, isAuditFor, isTechnical, measuringProbes } from "../document/index.ts";

const STEPS = 10_000;
/** The numbers have 13 bits for each probe. Nobody plants so many, but a ledger can come from anybody. */
export const MOST_PROBES = 10_000;

const decimal = (steps: number): Probability => `${Math.floor(steps / STEPS)}.${String(steps % STEPS).padStart(4, "0")}`;

/** U(seen, total, 1/tail): the smallest share, in steps, at which no more than `seen` of `total` turn up with a chance of at most one in `tail`. In whole numbers, so that every implementation finds the same. */
function upper(seen: number, total: number, tail: bigint): number {
  if (seen > total || total > MOST_PROBES) throw new RangeError(`no bound for ${seen} of ${total}`);
  if (seen === total) return STEPS;
  const all = BigInt(STEPS) ** BigInt(total);
  const isRare = (steps: number): boolean => {
    const [hit, miss] = [BigInt(steps), BigInt(STEPS - steps)];
    let [ways, power, sum] = [1n, 1n, 0n];
    for (let i = 0; i <= seen; i++) {
      sum = sum * miss + ways * power;
      ways = (ways * BigInt(total - i)) / BigInt(i + 1);
      power *= hit;
    }
    return sum * miss ** BigInt(total - seen) * tail <= all;
  };
  let [no, yes] = [0, STEPS];
  while (yes - no > 1) {
    const middle = (no + yes) >> 1;
    if (isRare(middle)) yes = middle;
    else no = middle;
  }
  return yes;
}

/** The 95% interval of Clopper and Pearson for a share of which `caught` of `total` were seen, rounded outwards. Without data it is everything. */
export const clopperPearson = (caught: number, total: number): { low: Probability; high: Probability } =>
  (total === 0 ? { low: decimal(0), high: decimal(STEPS) } : { low: decimal(STEPS - upper(total - caught, total, 40n)), high: decimal(upper(caught, total, 40n)) });

/** With a confidence of 95%, at most this share is wrong of what the sample was drawn from. */
export const residualError = (errors: number, reviewed: number): ResidualError => ({ reviewed, errors, bound: reviewed === 0 ? null : decimal(upper(errors, reviewed, 20n)) });

export interface CatchRate {
  readonly caught: number;
  readonly total: number;
  /** Who answered; absent if nobody did. */
  readonly by?: Actor;
  /** The family is what the configuration says; the answer did not show it. */
  readonly declared?: true;
}

/**
 * The probes of all completed audits of the document by the auditor in office. Behind one name there may have been
 * several models, and what one of them noticed says nothing about the next: only the audits of the last one count then.
 */
export function catchRate(events: Iterable<LedgerEvent>, view: DocumentView): CatchRate {
  interface Audit { claims: ReadonlySet<string>; probes: LedgerEvent<"probe.recorded">[]; checks: LedgerEvent<"check.recorded">[]; first?: { by: Actor; call: Ulid | undefined }; done: boolean }
  const audits = new Map<Ulid, Audit>();
  const declared = new Set<Ulid>();
  for (const event of events) {
    if (event.type === "audit.started") {
      if (isAuditFor(view, event)) audits.set(event.data.audit, { claims: new Set(event.data.claims.map((ref) => jcs(ref))), probes: [], checks: [], done: false });
    } else if (event.type === "audit.completed") {
      const audit = audits.get(event.data.audit);
      if (audit && view.has(event)) audit.done = event.data.outcome === "completed";
    } else if (event.type === "probe.recorded") {
      const audit = audits.get(event.data.audit);
      if (!audit || !view.has(event)) continue;
      if (event.data.verdict !== "inconclusive") audit.first ??= { by: event.actor, call: event.data.call };
      audit.probes.push(event);
    } else if (event.type === "check.recorded" && event.data.code === "M-SUPPORT-AUDIT" && view.has(event) && !isTechnical(event)) {
      const target = jcs(event.data.target);
      for (const audit of audits.values()) {
        if (audit.done || !audit.claims.has(target)) continue;
        audit.checks.push(event);
        audit.first ??= { by: event.actor, call: event.data.method?.call };
      }
    } else if (event.type === "model.responded" && event.data.outcome === "ok" && event.data.familyDeclared) declared.add(event.data.call);
  }
  const done = [...audits.values()].filter((audit) => audit.done);
  const last = done.findLast(({ first }) => first)?.first;
  const counted = done.every(({ first }) => !first || jcs(first.by) === jcs(last!.by)) ? done : done.filter(({ first }) => first && jcs(first.by) === jcs(last!.by));
  const probes = counted.flatMap((audit) => measuringProbes(audit.probes, audit.checks));
  return { caught: probes.filter(({ data }) => data.verdict === "fail").length, total: probes.length, ...(last && { by: last.by }), ...(last?.call !== undefined && declared.has(last.call) && { declared: true }) };
}
