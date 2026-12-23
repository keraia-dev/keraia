// SPDX-License-Identifier: AGPL-3.0-only

import { type AnswerSchema, type RoleQuestion, type RoleResult, askRole as ask } from "@keraia/providers";
import type { Role, Ulid } from "@keraia/schema";
import type { HostPorts, ModelCall, Transaction } from "../ports.ts";

/** What the role said or why it said nothing, and the call to name in `method.call`. */
export type AskedRole<T> = RoleResult<T> & { call: Ulid };

export interface RoleRequest<T extends AnswerSchema> extends RoleQuestion<T>, Pick<ModelCall, "sources" | "signal" | "doc" | "waiting"> {
  role: Exclude<Role, "generator">;
  /** Name under `[models]`. */
  model: string;
  /** As `ModelCall.settle`, for the last answer only: one that is asked for again has no meaning yet. */
  settle?(answer: AskedRole<T["static"]>): Promise<(tx: Transaction) => void>;
}

/**
 * Asks the extractor, the checker or the auditor for one object. An answer of the wrong shape is asked for again, at most
 * twice, each time as a call of its own. Whatever goes wrong at the provider is a typed failure and never a value.
 */
export async function askRole<T extends AnswerSchema>({ calls, models }: Pick<HostPorts, "calls" | "models">, { role, model, sources, signal, doc, waiting, settle, ...question }: RoleRequest<T>): Promise<AskedRole<T["static"]>> {
  let call: Ulid | undefined;
  const result = await ask<T>({ ...question, model: models.open(model).model }, async (request, judge) => {
    const ended = await calls.call({
      role, model, request, sources, signal, ...(doc !== undefined && { doc }), ...(waiting && { waiting }),
      async settle(end) {
        const answer = judge(end.outcome);
        return (answer && await settle?.({ ...answer, call: end.call })) ?? (() => {});
      },
    });
    call = ended.call;
    return ended.outcome;
  });
  return { ...result, call: call! };
}
