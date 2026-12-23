// SPDX-License-Identifier: AGPL-3.0-only

// Asks an auditor as an audit of the product asks it: the same instructions, the same form of a question, the same reading
// of the answer, as many at once. Only what an audit does around it is missing: the ledger, and claims of a project.

import { randomBytes } from "node:crypto";
import type { Policy, Usage } from "../../packages/schema/src/index.ts";
import type { CheckerPort } from "../../packages/host/src/ports.ts";
import { type ANSWER, type Answer, type Judgement, OUTPUT, judge, judgeScore } from "../../packages/host/src/verify/answer.ts";
import { ANSWER_MS, HOPELESS, MAX_OUTPUT } from "../../packages/host/src/verify/ask.ts";
import { AT_ONCE } from "../../packages/host/src/verify/audits.ts";
import { VERIFIER_PROMPT, questionText } from "../../packages/host/src/verify/prompt.ts";
import { FAILURE_REASON, type Provider, callRole } from "../../packages/providers/src/index.ts";
import type { Item } from "./questions.ts";

/**
 * `none`: the provider or the machine failed, or another model answered. That says nothing about the auditor and counts
 * nowhere. An answer that is late, malformed or refused is `inconclusive`, as in an audit: that is how this auditor is.
 */
export type Told = Pick<Judgement, "issue" | "score"> & { verdict: Judgement["verdict"] | "none"; reason?: string };
export interface Reply extends Told {
  id: string;
  answer?: Answer;
  /** Who answered, as the response says. */
  model?: string;
  /** Without the pauses that the provider asked for. */
  seconds: number;
  usage: Usage;
}
export interface Auditor { ask(item: Item, signal: AbortSignal): Promise<Reply> }

/** The provider lets nothing through until a person has changed something. */
export class Unusable extends Error { override readonly name = "Unusable"; }

const NOTHING: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/** Time that stands still while nobody works on the answer. */
class Watch {
  readonly #late = new AbortController();
  readonly late = this.#late.signal;
  #spent = 0;
  #since: number | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;

  go(): void {
    this.stand();
    this.#since = performance.now();
    this.#timer = setTimeout(() => this.#late.abort(), Math.max(0, ANSWER_MS - this.#spent));
  }
  stand(): void {
    clearTimeout(this.#timer);
    if (this.#since !== undefined) this.#spent += performance.now() - this.#since;
    this.#since = undefined;
  }
  get seconds(): number { return Math.round(this.#spent) / 1_000; }
}

export function modelAuditor(provider: Provider): Auditor {
  // As in an audit: the first model that answers behind the name is meant, and another one afterwards is not this auditor.
  let pinned: string | undefined;
  return {
    async ask(item, signal) {
      const watch = new Watch();
      const answer = await callRole<typeof ANSWER>({
        provider, system: VERIFIER_PROMPT, prompt: questionText({ ...item, fragments: [], inputs: [], sources: [] }, randomBytes(8).toString("hex")), output: OUTPUT, maxOutput: MAX_OUTPUT,
        signal: AbortSignal.any([signal, watch.late]),
        observe: ({ type }) => { if (type === "attempt") watch.go(); else if (type === "stop") watch.stand(); },
      });
      watch.stand();
      const told = (what: Told): Reply => ({ id: item.id, ...what, ...(answer.model !== "unknown" && { model: answer.model }), seconds: watch.seconds, usage: answer.usage });
      if (watch.late.aborted) return told({ verdict: "inconclusive", reason: "timeout" });
      if (!answer.ok) {
        const { failure } = answer;
        const reason = FAILURE_REASON[failure.kind];
        if (failure.kind === "malformed_output" || failure.kind === "provider_refusal") return told({ verdict: "inconclusive", reason });
        if (failure.kind === "outage" && HOPELESS.has(failure.error.kind)) throw new Unusable(failure.detail);
        if (failure.kind === "outage" && failure.error.kind === "timeout") return told({ verdict: "inconclusive", reason: "timeout" });
        return told({ verdict: "none", reason: `${reason}: ${failure.detail}` });
      }
      pinned ??= answer.model;
      if (answer.model !== pinned) return told({ verdict: "none", reason: `model_mismatch: ${pinned} answered before` });
      return { ...told(judge(answer.value, item)), answer: answer.value };
    },
  };
}

/** The small model on this machine, which gives a probability and reads no neighbouring paragraphs. */
export function localAuditor(checker: Pick<CheckerPort, "score">, limits: Policy["support"]["minicheck"]): Auditor {
  return {
    async ask({ id, statement, passages }) {
      const start = performance.now();
      const outcome = await checker.score([{ id: "1", claim: statement, document: passages.map(({ text }) => text.join("")).join("\n\n") }], ANSWER_MS);
      const seconds = Math.round(performance.now() - start) / 1_000;
      return { id, seconds, usage: NOTHING, ...(outcome.ok ? judgeScore(outcome.scores[0]!, limits) : { verdict: "none", reason: `${outcome.reason}: ${outcome.detail}` }) };
    },
  };
}

/** So many answers without a verdict at the beginning, and none with one, mean that nothing will come of it. */
const HOPE = 8;

export interface Asking {
  atOnce?: number;
  /** Sees each answer at once, so that what was paid for is kept. */
  keep(reply: Reply): void;
  /** Says before each question why no more are to be asked. */
  enough?(): string | undefined;
}

/** Asks one question after the other, several at a time. Resolves to the reason why some were not asked, if there is one. */
export async function askAll(auditor: Auditor, items: readonly Item[], { atOnce = AT_ONCE, keep, enough = () => undefined }: Asking): Promise<string | undefined> {
  const [left, stop] = [items.values(), new AbortController()];
  let [failed, answered] = [0, 0];
  let reason: string | undefined;
  await Promise.all(Array.from({ length: atOnce }, async () => {
    for (const item of left) {
      if ((reason ??= enough()) !== undefined) return;
      try {
        const reply = await auditor.ask(item, stop.signal);
        // What the others were asked when it became hopeless was not answered, and is asked again another time.
        if (stop.signal.aborted && reply.verdict === "none") return;
        keep(reply);
        if (reply.verdict === "none") failed += 1;
        else answered += 1;
        if (answered === 0 && failed >= HOPE) reason ??= `none of the first ${failed} questions was answered. The last one: ${reply.reason}`;
      } catch (error) {
        if (!(error instanceof Unusable)) throw error;
        reason ??= error.message;
        stop.abort();
      }
    }
  }));
  return reason;
}
