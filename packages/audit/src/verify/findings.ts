// SPDX-License-Identifier: AGPL-3.0-only

import { type FINDINGS, type Finding, type StepOutcome, VERIFY_STEPS, type VerifyReport, type VerifyStep } from "@keraia/schema";

export type Effect = Finding["effect"];

/** What a finding does if the rule that gives it does not say otherwise (docs/bundle-format.md, 9.3). All others break. */
const EFFECTS: Readonly<Record<string, Effect>> = {
  unproven_end: "opens", text_not_included: "opens", other_algorithm: "opens", response_missing: "opens", text_missing: "opens", other_renderer: "opens", parser_missing: "opens", no_answer: "opens",
  hidden_events: "tells", events_lost: "tells", new_information: "tells",
};

/** Enough to see what is wrong. A bundle that somebody broke on purpose can have a million findings. */
const MOST = 100;

type Where = Pick<Finding, "seq" | "path" | "claim" | "source" | "detail"> & { readonly effect?: Effect };

/** Everything a verification finds, and what follows from it for each step. */
export class Findings {
  readonly #kept = new Map<string, Finding[]>();
  readonly #omitted = new Map<string, number>();
  readonly #first = new Map<VerifyStep, Map<Effect, string>>();
  /** Steps that were not done, with the reason, and steps that have nothing to do. */
  readonly #skipped = new Map<VerifyStep, { outcome: StepOutcome; reason?: string }>();

  add<S extends VerifyStep>(step: S, code: (typeof FINDINGS)[S][number], { effect = EFFECTS[code] ?? "breaks", ...where }: Where = {}): void {
    const first = this.#first.get(step) ?? new Map<Effect, string>();
    this.#first.set(step, first);
    if (!first.has(effect)) first.set(effect, code);
    const key = `${step} ${code}`;
    const kept = this.#kept.get(key) ?? [];
    this.#kept.set(key, kept);
    if (kept.length < MOST) kept.push({ step, code, effect, ...where } as Finding);
    else this.#omitted.set(key, (this.#omitted.get(key) ?? 0) + 1);
  }

  /** Takes over what was found about a step before its turn. */
  take(other: Findings, wanted: VerifyStep): void {
    for (const { step, code, ...where } of [...other.#kept.values()].flat()) if (step === wanted) this.add(step, code as never, where);
    for (const [key, count] of other.#omitted) if (key.startsWith(`${wanted} `)) this.#omitted.set(key, (this.#omitted.get(key) ?? 0) + count);
  }

  skip(step: VerifyStep, outcome: "not_applicable" | "not_checked", reason?: string): void {
    this.#skipped.set(step, { outcome, ...(reason && { reason }) });
  }

  hasFailed(step: VerifyStep): boolean { return this.#first.get(step)?.has("breaks") ?? false; }
  get isBroken(): boolean { return VERIFY_STEPS.some((step) => this.hasFailed(step)); }

  /** In the order that everybody has: by step, position, path and code. */
  get report(): Pick<VerifyReport, "steps" | "findings" | "omitted"> {
    const steps = VERIFY_STEPS.map((step): VerifyReport["steps"][number] => {
      const skipped = this.#skipped.get(step);
      if (skipped) return { step, ...skipped };
      const first = this.#first.get(step);
      const [broken, open] = [first?.get("breaks"), first?.get("opens")];
      return broken ? { step, outcome: "failed", reason: broken } : open ? { step, outcome: "consistency_only", reason: open } : { step, outcome: "passed" };
    });
    const place = (one: Finding) => VERIFY_STEPS.indexOf(one.step);
    const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const findings = [...this.#kept.values()].flat().sort((a, b) => place(a) - place(b) || (a.seq ?? -1) - (b.seq ?? -1) || compare(a.path ?? "", b.path ?? "") || compare(a.code, b.code));
    const omitted = [...this.#omitted].map(([key, count]) => { const [step, code] = key.split(" ") as [VerifyStep, string]; return { step, code, count }; });
    return { steps, findings, omitted: omitted.sort((a, b) => VERIFY_STEPS.indexOf(a.step) - VERIFY_STEPS.indexOf(b.step) || compare(a.code, b.code)) };
  }
}

/**
 * A ledger from somebody else can lack anything or hold nonsense that no kernel writes. A rule that cannot be applied to it
 * is a finding. A disk that cannot be read is none, and neither is a defect that has nothing to do with the bundle: those go on.
 */
export function tryTo(check: () => void, otherwise: (detail: string) => void): void {
  try {
    check();
  } catch (error) {
    if ("syscall" in (error as Error)) throw error;
    otherwise((error as Error).message.slice(0, 300));
  }
}
