// SPDX-License-Identifier: AGPL-3.0-only

// Calls of the extractor, the checker and the auditor (spec 7.1, 7.6): one request, one JSON object,
// no tools, a clean context. Whatever goes wrong becomes a typed failure, never a verdict.

import { type CheckReason, type Usage, check } from "@keraia/schema";
import { isSameModel } from "./models.ts";
import { type Collected, type ResponseEvent, type RetryPolicy, collect, respond } from "./retry.ts";
import { parseJson } from "./schema.ts";
import { NO_USAGE, addUsage } from "./stream.ts";
import type { Effort, JsonSchema, ModelRequest, Provider, ProviderFailure } from "./types.ts";

/** A TypeBox schema, as `@keraia/schema` builds them. */
export type AnswerSchema = Parameters<typeof check>[0];
type Value<T extends AnswerSchema> = T["static"];

export interface RoleQuestion<T extends AnswerSchema> {
  /** The model that has to answer. */
  model: string;
  system: string;
  prompt: string;
  /** Shape of the answer. The answer is checked against all of it, whatever the provider promises. */
  output: { name: string; schema: T };
  maxOutput?: number;
  effort?: Effort;
  temperature?: number;
}

export interface RoleCall<T extends AnswerSchema> extends Omit<RoleQuestion<T>, "model"> {
  provider: Provider;
  signal?: AbortSignal;
  retry?: Partial<RetryPolicy>;
  /** Sees every event of every attempt before the call goes on, so that the ledger can record it. */
  observe?: (event: ResponseEvent) => void | Promise<void>;
}

/** What an answer means for the role, or `undefined` if it will be asked for again. Pure, so whoever records the answer can ask as well. */
export type Judge<T> = (outcome: Collected) => RoleResult<T> | undefined;
/** One request with all its attempts. */
export type Ask<T> = (request: ModelRequest, judge: Judge<T>) => Promise<Collected>;

export type RoleFailure =
  /** No valid answer after two retries. */
  | { kind: "malformed_output"; detail: string }
  | { kind: "provider_refusal"; detail: string }
  /** Another model answered, or the response does not say which one did. */
  | { kind: "model_mismatch"; detail: string }
  /** The provider gave no response: see `error`. */
  | { kind: "outage"; detail: string; error: ProviderFailure };

/** The reason a check records when its model gave no verdict. */
export const FAILURE_REASON = {
  malformed_output: "malformed_output", provider_refusal: "provider_refusal", model_mismatch: "model_mismatch", outage: "provider_error",
} as const satisfies Record<RoleFailure["kind"], CheckReason>;

export type RoleResult<T> =
  & ({ ok: true; value: T } | { ok: false; failure: RoleFailure })
  /** Who answered last, as the response says; `usage` covers all attempts. */
  & { model: string; family: string; familyDeclared?: true; responseId?: string; attempts: number; usage: Usage };

/** Retries after an answer that is not what was asked for. */
const MAX_REPAIRS = 2;

/** Asks one provider directly. The attempts of all requests are counted through. */
export function callRole<T extends AnswerSchema>({ provider, signal, retry, observe, ...question }: RoleCall<T>): Promise<RoleResult<Value<T>>> {
  let firstAttempt = 1;
  return askRole({ ...question, model: provider.model }, async (request) => {
    const outcome = await collect(respond(provider, request, { firstAttempt, ...(signal && { signal }), ...(retry && { retry }) }), observe);
    firstAttempt = attemptOf(outcome) + 1;
    return outcome;
  });
}

const attemptOf = (outcome: Collected): number => (outcome.ok ? outcome.response.attempt : outcome.attempt);

/** Asks until there is an answer of the right shape, a failure that asking again does not mend, or no patience left. */
export async function askRole<T extends AnswerSchema>({ model, system, prompt, output, ...params }: RoleQuestion<T>, ask: Ask<Value<T>>): Promise<RoleResult<Value<T>>> {
  let usage = NO_USAGE;
  let problem = "";
  for (let repairs = 0; ; repairs += 1) {
    const text = problem === "" ? prompt : `${prompt}\n\nAn earlier answer was not accepted (${problem}). Answer again with exactly one JSON object of the required shape.`;
    const [before, last] = [usage, repairs === MAX_REPAIRS];
    const read = (outcome: Collected): RoleResult<Value<T>> | string => {
      const reading = readAnswer(model, output.schema, outcome);
      if (!reading.ok && reading.failure.kind === "malformed_output" && !last) return reading.failure.detail;
      return { ...reading, ...whoAnswered(outcome), usage: addUsage(before, outcome.spent) };
    };
    const outcome = await ask({
      system, messages: [{ role: "user", text }], output: { name: output.name, schema: output.schema as unknown as JsonSchema }, ...params,
    }, (given) => { const result = read(given); return typeof result === "string" ? undefined : result; });
    const result = read(outcome);
    if (typeof result !== "string") return result;
    problem = result;
    usage = addUsage(usage, outcome.spent);
  }
}

function whoAnswered(outcome: Collected): { model: string; family: string; familyDeclared?: true; responseId?: string; attempts: number } {
  if (!outcome.ok) return { model: "unknown", family: "unknown", attempts: outcome.attempt };
  const { model, family, familyDeclared, responseId, attempt } = outcome.response;
  return { model, family, ...(familyDeclared && { familyDeclared }), ...(responseId !== undefined && { responseId }), attempts: attempt };
}

type Reading<T> = { ok: true; value: T } | { ok: false; failure: RoleFailure };

function readAnswer<T extends AnswerSchema>(model: string, schema: T, outcome: Collected): Reading<Value<T>> {
  const failed = (failure: RoleFailure): Reading<Value<T>> => ({ ok: false, failure });
  if (!outcome.ok) {
    const { error } = outcome;
    return failed(error.kind === "malformed_output" ? { kind: "malformed_output", detail: error.detail } : { kind: "outage", detail: error.detail, error });
  }
  const { response } = outcome;
  // Checked first: what another model says, refusals included, is not this verifier's answer.
  if (!isSameModel(model, response.model)) {
    return failed({ kind: "model_mismatch", detail: response.model === "unknown" ? "the response does not name the model that answered" : `asked ${model}, answered by ${response.model}` });
  }
  if (response.stop === "refusal") return failed({ kind: "provider_refusal", detail: "the provider refused to answer" });
  const answer = accept(schema, response.stop, response.text);
  return answer.ok ? answer : failed({ kind: "malformed_output", detail: answer.problem });
}

function accept<T extends AnswerSchema>(schema: T, stop: string, text: string): { ok: true; value: Value<T> } | { ok: false; problem: string } {
  if (stop !== "end") return { ok: false, problem: "it was cut off at the output limit" };
  const parsed = parseJson(text);
  if (!parsed.ok) return { ok: false, problem: "it was not one JSON object" };
  const checked = check<AnswerSchema>(schema, parsed.value);
  return checked.ok ? checked : { ok: false, problem: `${checked.path || "/"}: ${checked.problem}` };
}
