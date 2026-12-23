// SPDX-License-Identifier: AGPL-3.0-only

// What is said about audits, and how much the auditor notices. How an audit ended is computed by the kernel. A share
// without data is `null` and never a number, because a number would be compared with a limit (AUDIT-16).

import { type DocumentView, isAuditFor, isTechnical, labelClaims, measuringProbes } from "@keraia/kernel/document";
import { auditResult } from "@keraia/kernel/release";
import type { Actor, EventData, Probability, RoleBinding, Slug, Ulid } from "@keraia/schema";
import type { State } from "../ports.ts";
import { type Audit, type ProbeEvent, activeView, verifyState } from "./facts.ts";
import { clopperPearson, isBelow, share } from "./interval.ts";

const measured = ({ probes, checks }: Audit): ProbeEvent[] => measuringProbes(probes, checks);
const caughtOf = (probes: readonly ProbeEvent[]): number => probes.filter(({ data }) => data.verdict === "fail").length;
const answered = (probes: readonly ProbeEvent[]): boolean => probes.some(({ data }) => data.verdict !== "inconclusive");

// ---- who audited

export interface VerifierIdentity {
  method: "llm" | "minicheck";
  provider?: string;
  /** The model that answered, or the configured one if none did. */
  model: string;
  family?: string;
  familyDeclared?: true;
  relation?: "different" | "same" | "unknown";
}

type Known = Exclude<RoleBinding, { method: "none" }>;

/** Until somebody has answered, model and family stand only in the settings, and nothing follows from them (READ-09). */
function identityOf(binding: Known, by: AnsweredBy | undefined, generators: ReadonlySet<string>, declared: ReadonlySet<string>): VerifierIdentity {
  if (binding.method === "minicheck") return { method: "minicheck", model: binding.model };
  const { model, family } = by ?? binding;
  return { method: "llm", provider: binding.provider, model, family, ...((!by || by.declared) && { familyDeclared: true }), relation: by ? relationOf(family, generators, declared) : UNKNOWN };
}

const UNKNOWN = "unknown";
/**
 * How the family of a verifier relates to those of the generators whose text it judges. One name that is unknown, or
 * that only the configuration has `declared`, leaves everything open, except that equal is equal.
 */
export function relationOf(family: string, generators: ReadonlySet<string>, declared: ReadonlySet<string> = new Set()): "different" | "same" | "unknown" {
  if (family === UNKNOWN || generators.size === 0) return UNKNOWN;
  if (generators.has(family)) return "same";
  return [family, ...generators].some((name) => name === UNKNOWN || declared.has(name)) ? UNKNOWN : "different";
}

const familyOf = (actor: Actor): string[] => (actor.kind === "model" ? [actor.family] : []);
/** Families of the models that wrote the present claims, and of the colleagues that the writer has asked: their words may be in the text. */
export const generatorFamilies = (view: DocumentView): ReadonlySet<string> => new Set([...[...view.claims.values()].flatMap(({ current }) => familyOf(current.author)), ...view.colleagues()]);

interface AnsweredBy { model: string; family: string; declared: boolean }

/** Who gave the verdicts of an audit: the first model that answered, because another one afterwards is not this auditor (AUDIT-15). */
function answeredBy(state: State, { checks, probes }: Audit): AnsweredBy | undefined {
  const given = [...checks.filter((check) => !isTechnical(check)).map(({ seq, actor, data }) => ({ seq, actor, call: data.method?.call })), ...probes.filter(({ data }) => data.verdict !== "inconclusive").map(({ seq, actor, data }) => ({ seq, actor, call: data.call }))];
  const first = given.toSorted((a, b) => a.seq - b.seq)[0];
  return first?.actor.kind === "model" ? { model: first.actor.model, family: first.actor.family, declared: first.call !== undefined && state.of(verifyState).declared.has(first.call) } : undefined;
}

// ---- for clients

/** `null` where there is no data. */
export interface Rate { total: number; caught: number; rate: Probability | null; low: Probability | null; high: Probability | null }

const NO_RATE = { rate: null, low: null, high: null };
function rateOf(probes: readonly ProbeEvent[]): Rate {
  const [total, caught] = [probes.length, caughtOf(probes)];
  return { total, caught, ...(answered(probes) ? { rate: share(caught, total), ...clopperPearson(caught, total) } : NO_RATE) };
}

export interface AuditSummary extends Pick<EventData<"audit.completed">, "verdicts" | "gap" | "controls"> {
  audit: Ulid;
  document: Slug;
  trigger: EventData<"audit.started">["trigger"];
  state: "running" | "completed" | "aborted";
  startedAt: string;
  endedAt?: string;
  auditor: VerifierIdentity;
  repeatable: number;
  probes: Rate;
}

/** An audit as a client sees it. How probes went is said when it is over: until then they would show which question was one. */
export function auditSummary(state: State, id: Ulid): AuditSummary | undefined {
  const audit = state.of(verifyState).audits.get(id);
  if (!audit) return undefined;
  const { started, ended, checks } = audit;
  const { document, trigger, auditor } = started.data;
  const { verdicts, gap } = ended?.data ?? auditResult(state, id);
  return {
    audit: id, document, trigger, state: ended?.data.outcome ?? "running", startedAt: started.ts, ...(ended && { endedAt: ended.ts }),
    auditor: identityOf(auditor as Known, answeredBy(state, audit), generatorFamilies(activeView(state, document)!), state.of(verifyState).declaredFamilies), verdicts, repeatable: checks.filter(isTechnical).length,
    probes: ended ? rateOf(measured(audit)) : rateOf([]), ...(ended?.data.controls && { controls: ended.data.controls }), gap,
  };
}

export interface Sensitivity extends Rate {
  /** Whether claims are verified on the word of this auditor although it notices too little, or nobody knows how much. */
  weak: boolean;
}

/**
 * What the auditor in office noticed in all completed audits of the document. Asked for the gate: `weak` opens the
 * obligation `weak_auditor`. The share of synthetic changes it noticed is no error rate, and no guarantee for real claims.
 */
export function sensitivity(state: State, view: DocumentView): Sensitivity {
  const own = [...state.of(verifyState).audits.values()].filter(({ started }) => isAuditFor(view, started)).map((audit) => ({ audit, by: answeredBy(state, audit) }));
  const office = own.findLast(({ by }) => by)?.by;
  // Behind one name there may have been several models. What one of them noticed says nothing about the next.
  const probes = own.filter(({ audit, by }) => audit.ended?.data.outcome === "completed" && (!office || !by || by.model === office.model)).flatMap(({ audit }) => measured(audit));
  const rate = rateOf(probes);
  const relied = [...labelClaims(view).values()].some(({ result }) => result.label === "verified" && result.by === "M");
  return { ...rate, weak: relied && (rate.rate === null || isBelow(rate.caught, rate.total, view.policy.probes.min_catch_rate)) };
}
