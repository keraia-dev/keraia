// SPDX-License-Identifier: AGPL-3.0-only

// One question to a verifier, from the texts to the recorded answer. Whatever goes wrong on the way is `inconclusive` with
// a reason and never a pass: no answer, a late one, one of another model, one that says two things (AUDIT-06, AUDIT-07).

import { BlobError, hashJson } from "@keraia/kernel/core";
import { FAILURE_REASON } from "@keraia/providers";
import type { Actor, BlobRef, CheckMethod, CheckReason, DocumentId, ExtractionFailure, ModelError, Policy, RoleBinding, Ulid } from "@keraia/schema";
import { type AskedRole, askRole } from "../calls/role.ts";
import type { Clock, HostPorts, Transaction, Waiting } from "../ports.ts";
import { type ANSWER, type Answer, type Judgement, OUTPUT, judge, judgeScore } from "./answer.ts";
import { questionText } from "./prompt.ts";
import { type Asked, type Question, Texts, compose } from "./question.ts";

export type AskPorts = Pick<HostPorts, "clock" | "random" | "log" | "journal" | "blobs" | "calls" | "models" | "checker">;

export interface Answered {
  readonly judgement: Judgement;
  /** Who said it. For a technical failure: who should have. */
  readonly actor: Actor;
  readonly method?: CheckMethod;
  readonly inputs: BlobRef[];
  readonly call?: Ulid;
}

export interface Verifier {
  /**
   * Asks, and runs `record` in the command that ends the call, so that a verdict that was paid for is in the ledger or its
   * answer is not. Rejects with `Cancelled` if `signal` ended it, and with `Unusable` if asking for anything else is
   * pointless too. Both record nothing.
   */
  ask(asked: Asked, signal: AbortSignal, record: (tx: Transaction, answer: Answered) => void): Promise<Answered>;
}

/** Nobody waits for the answer any more. */
export class Cancelled extends Error {
  override readonly name = "Cancelled";
}

/** The provider lets nothing through until a person has changed something. */
export class Unusable extends Error {
  override readonly name = "Unusable";
  readonly reason: ModelError;

  constructor(reason: ModelError) {
    super(reason);
    this.reason = reason;
  }
}
export const HOPELESS: ReadonlySet<ModelError> = new Set(["auth", "quota", "not_isolated"]);

/** An answer that takes longer counts as none. Time in which the provider asked us to wait is not counted. */
export const ANSWER_MS = 600_000;
/** Room for the thoughts of a model that thinks before it answers. */
export const MAX_OUTPUT = 16_000;

type LlmBinding = Extract<RoleBinding, { method: "llm" }>;
type LocalBinding = Extract<RoleBinding, { method: "minicheck" }>;

export interface ModelRole {
  readonly role: "checker" | "auditor";
  /** Whom the session names, and its name under `[models]`. */
  readonly binding: LlmBinding;
  readonly model: string;
  readonly prompt: BlobRef;
  readonly doc: DocumentId;
  /** Why no question gets through at the moment, or `null` when at least one does. */
  waiting?(on: Waiting | null): void;
}

/** A model of a provider. For an auditor, the first one that answers behind the configured name is meant, and another one is not this auditor (AUDIT-15). */
export class ModelVerifier implements Verifier {
  readonly #ports: AskPorts;
  readonly #role: ModelRole;
  readonly #texts: Texts;
  readonly #open = new Map<symbol, Waiting | null>();
  #system: Promise<string> | undefined;
  #pinned: { model: string; family: string } | undefined;

  constructor(ports: AskPorts, role: ModelRole) {
    this.#ports = ports;
    this.#role = role;
    this.#texts = new Texts(ports.blobs);
  }

  async ask(asked: Asked, signal: AbortSignal, record: (tx: Transaction, answer: Answered) => void): Promise<Answered> {
    const { clock, journal, random } = this.#ports;
    const { role, model, prompt, doc } = this.#role;
    const question = await composed(this.#ports, this.#texts, asked);
    if (!question) return this.#recorded(record, { judgement: failed("checker_error"), ...this.#who(), inputs: [] });
    const system = await (this.#system ??= this.#ports.blobs.read(prompt).then((bytes) => new TextDecoder().decode(bytes)));

    const [id, deadline] = [Symbol(), new Deadline(clock, ANSWER_MS, signal)];
    this.#waits(id, null);
    let answered: Answered | undefined;
    let [written, over] = [false, undefined as Cancelled | Unusable | undefined];
    try {
      const end = await askRole<typeof ANSWER>(this.#ports, {
        role, model, doc, system, prompt: questionText(question, Buffer.from(random(8)).toString("hex")), output: OUTPUT, maxOutput: MAX_OUTPUT,
        sources: question.sources, signal: deadline.signal,
        waiting: (on) => { deadline.stand(on !== null); this.#waits(id, on); },
        settle: async (answer) => {
          const result = this.#read(question, answer, deadline, signal);
          if (result instanceof Error) {
            over = result;
            return () => {};
          }
          answered = result;
          return (tx) => { record(tx, result); written = true; };
        },
      });
      if (!answered && !over) {
        const result = this.#read(question, end, deadline, signal);
        if (result instanceof Error) over = result;
        else answered = result;
      }
    } finally {
      deadline.end();
      this.#waits(id);
    }
    if (!answered) throw over!;
    return written ? answered : this.#recorded(record, answered, journal);
  }

  #waits(id: symbol, on?: Waiting | null): void {
    if (on === undefined) this.#open.delete(id);
    else this.#open.set(id, on);
    const all = [...this.#open.values()];
    this.#role.waiting?.(all.length > 0 && all.every(Boolean) ? all[0]! : null);
  }

  async #recorded(record: (tx: Transaction, answer: Answered) => void, answer: Answered, journal = this.#ports.journal): Promise<Answered> {
    await journal.record((tx) => { record(tx, answer); });
    return answer;
  }

  #read(question: Question, answer: AskedRole<Answer>, deadline: Deadline, signal: AbortSignal): Answered | Cancelled | Unusable {
    const result = (judgement: Judgement): Answered => ({ judgement, ...this.#who(answer.call), inputs: question.inputs });
    if (!answer.ok && answer.failure.kind === "outage") {
      const { kind } = answer.failure.error;
      if (signal.aborted && kind === "aborted") return new Cancelled();
      if (HOPELESS.has(kind)) return new Unusable(kind);
      if (kind === "timeout") return result(failed("timeout"));
    }
    // Whatever came after the deadline, in time for the socket or not, was not awaited any more.
    if (deadline.passed) return result(failed("timeout"));
    if (!answer.ok) return result(failed(FAILURE_REASON[answer.failure.kind]));
    const { model, family } = answer;
    if (this.#role.role === "auditor") {
      this.#pinned ??= { model, family };
      if (model !== this.#pinned.model || family !== this.#pinned.family) return result(failed("model_mismatch"));
    }
    return { ...result(judge(answer.value, question)), ...this.#who(answer.call, { model, family }) };
  }

  #who(call?: Ulid, by?: { model: string; family: string }): Pick<Answered, "actor" | "method" | "call"> {
    const { role, binding, prompt } = this.#role;
    const { model, family } = by ?? this.#pinned ?? binding;
    return { actor: { kind: "model", role, provider: binding.provider, model, family }, method: { prompt: prompt.sha256, ...(call !== undefined && { call }) }, ...(call !== undefined && { call }) };
  }
}

const failed = (reason: CheckReason): Judgement => ({ verdict: "inconclusive", reason });

/** Without its texts there is no question. Whoever asks later may find them again, so this is a failure of the technique. */
async function composed(ports: AskPorts, texts: Texts, asked: Asked): Promise<Question | undefined> {
  try {
    return await compose(ports, texts, asked);
  } catch (error) {
    if (!(error instanceof BlobError)) throw error;
    ports.log.write("error", "question_without_text", { fragments: asked.fragments.length });
    return undefined;
  }
}

const LOCAL_FAILURE: Readonly<Record<ExtractionFailure, CheckReason>> = {
  timeout: "timeout", crashed: "worker_unavailable", worker_unavailable: "worker_unavailable", invalid_output: "malformed_output",
  unsupported: "checker_error", too_large: "checker_error", out_of_memory: "checker_error",
};

/** The small model on this machine. It gives a probability; what that means is policy. */
export class LocalVerifier implements Verifier {
  readonly #ports: AskPorts;
  readonly #binding: LocalBinding;
  readonly #limits: Policy["support"]["minicheck"];
  readonly #texts: Texts;
  #same: Promise<CheckReason | null> | undefined;

  constructor(ports: AskPorts, binding: LocalBinding, limits: Policy["support"]["minicheck"]) {
    this.#ports = ports;
    this.#binding = binding;
    this.#limits = limits;
    this.#texts = new Texts(ports.blobs);
  }

  async ask(asked: Asked, signal: AbortSignal, record: (tx: Transaction, answer: Answered) => void): Promise<Answered> {
    const question = await composed(this.#ports, this.#texts, asked);
    const judgement = question ? await unless(signal, this.#score(question)) : failed("checker_error");
    const { model, revision, weights } = this.#binding;
    const answer: Answered = { judgement, actor: { kind: "tool", name: model, version: revision }, method: { revision, weights }, inputs: question?.inputs ?? [] };
    await this.#ports.journal.record((tx) => { record(tx, answer); });
    return answer;
  }

  async #score({ statement, passages }: Question): Promise<Judgement> {
    const other = await (this.#same ??= this.#identity());
    if (other) return failed(other);
    const outcome = await this.#ports.checker.score([{ id: "1", claim: statement, document: passages.map(({ text }) => text.join("")).join("\n\n") }], ANSWER_MS);
    return outcome.ok ? judgeScore(outcome.scores[0]!, this.#limits) : failed(LOCAL_FAILURE[outcome.reason]);
  }

  /** Whether the worker has the weights that the session names. */
  async #identity(): Promise<CheckReason | null> {
    const found = await this.#ports.checker.identity();
    if (!found.ok) return "worker_unavailable";
    const { binding } = found;
    return hashJson(binding) === hashJson(this.#binding) ? null : "model_mismatch";
  }
}

/** The work goes on without us when `signal` fires; its result is dropped. */
async function unless<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  const given = Promise.withResolvers<never>();
  const give = () => given.reject(new Cancelled());
  if (signal.aborted) give();
  signal.addEventListener("abort", give);
  try {
    return await Promise.race([work, given.promise]);
  } finally {
    signal.removeEventListener("abort", give);
  }
}

/** Fires `signal` after some time that was not spent waiting for a slot or for the provider's own pause. */
class Deadline {
  readonly #clock: Clock;
  readonly #abort = new AbortController();
  readonly signal: AbortSignal;
  #left: number;
  #since: number | undefined;
  #cancel: (() => void) | undefined;
  passed = false;

  constructor(clock: Clock, ms: number, outer: AbortSignal) {
    this.#clock = clock;
    this.#left = ms;
    this.signal = AbortSignal.any([outer, this.#abort.signal]);
    this.stand(false);
  }

  /** Stops the time or lets it go on. */
  stand(still: boolean): void {
    if (still === (this.#since === undefined) || this.passed) return;
    if (still) {
      this.#left -= this.#clock.monotonic() - this.#since!;
      this.end();
    } else {
      this.#since = this.#clock.monotonic();
      this.#cancel = this.#clock.after(Math.max(0, this.#left), () => {
        this.passed = true;
        this.#abort.abort();
      });
    }
  }

  end(): void {
    this.#cancel?.();
    this.#cancel = this.#since = undefined;
  }
}
