// SPDX-License-Identifier: AGPL-3.0-only

// A scripted model for tests (spec 7.6). It goes through the same contract, lowering and lifting
// as the real providers, so a scenario sees what the host would see.

import type { Capabilities, ModelError, Usage } from "@keraia/schema";
import { Failure } from "./failure.ts";
import type { NativeRequest } from "./lower.ts";
import { type RawEvent, type StreamOptions, defineProvider, toolEvent, unlessAborted } from "./stream.ts";
import type { Finished, Provider } from "./types.ts";

export type FauxStep =
  | { text: string }
  | { reasoning: string }
  /** `json` instead of `arguments` for a call whose arguments are not valid JSON. */
  | { call: string; arguments?: unknown; json?: string; id?: string }
  | { usage: Usage }
  /** Breaks the stream at this point. */
  | { fail: ModelError; detail?: string; status?: number; retryAfterMs?: number }
  /** The connection closes without a word. */
  | "cut"
  /** Nothing more arrives, until the caller gives up. */
  | "hang";

export interface FauxTurn {
  steps: readonly FauxStep[];
  /** By default `tool_use` after a call and `end` otherwise. */
  stop?: Finished;
  /** The model that answers, by default the requested one; `null` for a response that names none. */
  model?: string | null;
}

export type FauxScript = readonly (FauxTurn | ((request: NativeRequest) => FauxTurn))[];

export interface FauxOptions extends StreamOptions {
  model?: string;
  family?: string;
  capabilities?: Capabilities;
}

export interface FauxProvider extends Provider {
  /** Every request that reached the model, as the model saw it. */
  readonly requests: readonly NativeRequest[];
}

const CAPABLE: Capabilities = { tools: true, structured_output: "json_schema", context_window: 200_000, max_output: 32_000 };

/** One turn per attempt. A script that runs out fails the test instead of improvising. */
export function faux(script: FauxScript, { model = "faux-1", family, capabilities, ...options }: FauxOptions = {}): FauxProvider {
  const requests: NativeRequest[] = [];
  const provider = defineProvider({ provider: "faux", model, ...(family !== undefined && { family }), capabilities: { ...CAPABLE, ...capabilities } }, async function* (request, signal) {
    const entry = script[requests.length];
    requests.push(request);
    if (!entry) throw new Failure("invalid_request", `the faux script has ${script.length} turns and was asked for one more`);
    yield* play(typeof entry === "function" ? entry(request) : entry, model, requests.length, signal);
  }, options);
  return { ...provider, requests };
}

async function* play(turn: FauxTurn, model: string, count: number, signal: AbortSignal): AsyncGenerator<RawEvent> {
  yield { type: "response_meta", model: turn.model === null ? undefined : (turn.model ?? model), responseId: `faux-${count}` };
  const calls: RawEvent[] = [];
  const stop = turn.stop ?? (turn.steps.some((step) => typeof step === "object" && "call" in step) ? "tool_use" : "end");
  for (const [index, step] of turn.steps.entries()) {
    if (step === "cut") return;
    if (step === "hang") await unlessAborted(new Promise(() => {}), signal);
    else if ("text" in step) yield { type: "text_delta", text: step.text };
    else if ("reasoning" in step) yield { type: "reasoning_delta", text: step.reasoning };
    else if ("usage" in step) yield { type: "usage", usage: step.usage };
    else if ("fail" in step) throw new Failure(step.fail, step.detail ?? "scripted", step);
    else calls.push(toolEvent({ id: step.id ?? `call-${count}-${index}`, name: step.call, json: step.json ?? JSON.stringify(step.arguments ?? {}) }, stop));
  }
  yield* calls;
  yield { type: "stop", reason: stop, raw: JSON.stringify(turn.steps) };
}
