// SPDX-License-Identifier: AGPL-3.0-only

// The turn that a provider wants back, made again from the record of its answer: the process that goes on with a
// conversation may not be the one that received it. Both ways lead through the same function.

import type { NativeTurn } from "../types.ts";
import { contentAgain } from "./gemini.ts";
import { itemsAgain } from "./openai-responses.ts";

/**
 * `raw` is what `stop` brought, `ids` are those of all calls of the answer, in any order. `undefined` for the protocols
 * outside this directory, and for a record that is not one of an answer with these calls.
 */
export function recordedTurn(provider: string, raw: string, ids: readonly string[]): NativeTurn | undefined {
  if (provider !== "gemini" && provider !== "openai-responses") return undefined;
  try {
    const answer = JSON.parse(raw);
    const turn = provider === "gemini" ? contentAgain(answer.candidates[0].content.parts) : itemsAgain(answer.output);
    return JSON.stringify([...ids].sort()) === JSON.stringify([...turn.ids].sort()) ? { provider, content: turn.content } : undefined;
  } catch {
    return undefined;
  }
}
