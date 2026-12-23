// SPDX-License-Identifier: AGPL-3.0-only

// Calls of the extractor, the checker and the auditor (spec 7.1, 7.6): one request, one JSON object,
// no tools, a clean context. Whatever goes wrong becomes a typed failure, never a verdict.

import { type CheckReason, type Usage, check } from "@keraia/schema";
import { isSameModel } from "./models.ts";
import { type ResponseEvent, type RetryPolicy, collect, respond } from "./retry.ts";
import { parseJson } from "./schema.ts";
import { NO_USAGE, addUsage } from "./stream.ts";
import type { Effort, JsonSchema, Provider, ProviderFailure } from "./types.ts";

/** A TypeBox schema, as `@keraia/schema` builds them. */
type Schema = Parameters<typeof check>[0];
type Value<T extends Schema> = T["static"];

export interface RoleCall<T extends Schema> {
  provider: Provider;
  system: string;
  prompt: string;
  /** Shape of the answer. The answer is checked against all of it, whatever the provider promises. */
  output: { name: string; schema: T };
  maxOutput?: number;
  effort?: Effort;
  temperature?: number;
  signal?: AbortSignal;
  retry?: Partial<RetryPolicy>;
  /** Sees every event of every attempt before the call goes on, so that the ledger can record it. */
  observe?: (event: ResponseEvent) => void | Promise<void>;
}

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

export async function callRole<T extends Schema>({ provider, system, prompt, output, signal, retry, observe, ...params }: RoleCall<T>): Promise<RoleResult<Value<T>>> {
  let firstAttempt = 1;
  let usage = NO_USAGE;
  let problem = "";
  for (let repairs = 0; ; repairs += 1) {
    const text = problem === "" ? prompt : `${prompt}\n\nAn earlier answer was not accepted (${problem}). Answer again with exactly one JSON object of the required shape.`;
    const result = await collect(respond(provider, {
      system, messages: [{ role: "user", text }], output: { name: output.name, schema: output.schema as unknown as JsonSchema }, ...params,
    }, { firstAttempt, ...(signal && { signal }), ...(retry && { retry }) }), observe);
    usage = addUsage(usage, result.spent);
    const attempts = result.ok ? result.response.attempt : result.attempt;
    firstAttempt = attempts + 1;

    if (!result.ok) {
      const who = { model: "unknown", family: "unknown", attempts, usage };
      if (result.error.kind !== "malformed_output") return { ok: false, failure: { kind: "outage", detail: result.error.detail, error: result.error }, ...who };
      problem = result.error.detail;
      if (repairs === MAX_REPAIRS) return { ok: false, failure: { kind: "malformed_output", detail: problem }, ...who };
      continue;
    }

    const { response } = result;
    const who = {
      model: response.model, family: response.family, ...(response.familyDeclared && { familyDeclared: response.familyDeclared }),
      ...(response.responseId !== undefined && { responseId: response.responseId }), attempts, usage,
    };
    // Checked first: what another model says, refusals included, is not this verifier's answer.
    if (!isSameModel(provider.model, response.model)) {
      const detail = response.model === "unknown" ? "the response does not name the model that answered" : `asked ${provider.model}, answered by ${response.model}`;
      return { ok: false, failure: { kind: "model_mismatch", detail }, ...who };
    }
    if (response.stop === "refusal") return { ok: false, failure: { kind: "provider_refusal", detail: "the provider refused to answer" }, ...who };
    const answer = accept(output.schema, response.stop, response.text);
    if (answer.ok) return { ok: true, value: answer.value, ...who };
    problem = answer.problem;
    if (repairs === MAX_REPAIRS) return { ok: false, failure: { kind: "malformed_output", detail: problem }, ...who };
  }
}

function accept<T extends Schema>(schema: T, stop: string, text: string): { ok: true; value: Value<T> } | { ok: false; problem: string } {
  if (stop !== "end") return { ok: false, problem: "it was cut off at the output limit" };
  const parsed = parseJson(text);
  if (!parsed.ok) return { ok: false, problem: "it was not one JSON object" };
  const checked = check<Schema>(schema, parsed.value);
  return checked.ok ? checked : { ok: false, problem: `${checked.path || "/"}: ${checked.problem}` };
}
