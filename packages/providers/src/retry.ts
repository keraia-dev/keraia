// SPDX-License-Identifier: AGPL-3.0-only

// Attempts and retries (spec 7.4). The SDKs' own retries are off: every attempt must reach the ledger.

import type { Usage } from "@keraia/schema";
import { NO_USAGE, addUsage } from "./stream.ts";
import { type Time, systemTime } from "./time.ts";
import type { DiscardedCall, Finished, ModelRequest, NativeTurn, Provider, ProviderFailure, StopEvent, StreamEvent, ToolCall } from "./types.ts";

export interface RetryPolicy {
  /** Retries after the first attempt. */
  maxRetries: number;
  baseMs: number;
  maxMs: number;
  /** A provider that asks for a longer pause gets no retry; the caller sees `retryAfterMs`. */
  maxRetryAfterMs: number;
}

export const DEFAULT_RETRY: RetryPolicy = { maxRetries: 4, baseMs: 1_000, maxMs: 60_000, maxRetryAfterMs: 300_000 };

export type ResponseEvent =
  /** An attempt is about to start. Nothing is sent before the consumer asks for the next event, so it can record the request first. */
  | { type: "attempt"; attempt: number }
  /** With `retryInMs` another attempt follows after that pause; whatever this attempt streamed is void. */
  | (StopEvent & { retryInMs?: number })
  | Exclude<StreamEvent, StopEvent>;

export interface RespondOptions {
  signal?: AbortSignal;
  /** Number of the first attempt, when one call continues after earlier attempts. */
  firstAttempt?: number;
  retry?: Partial<RetryPolicy>;
  /** Between 0 and 1. */
  random?: () => number;
  time?: Pick<Time, "after">;
}

/** Attempts until one succeeds, fails for good, or the retries are used up. Ends with a `stop` without `retryInMs`. */
export async function* respond(provider: Provider, request: ModelRequest, { signal, firstAttempt = 1, retry, random = Math.random, time = systemTime }: RespondOptions = {}): AsyncGenerator<ResponseEvent, void, undefined> {
  const policy = { ...DEFAULT_RETRY, ...retry };
  for (let retries = 0; ; retries += 1) {
    yield { type: "attempt", attempt: firstAttempt + retries };
    let stop: StopEvent | undefined;
    let pause: number | undefined;
    for await (const event of provider.stream(request, signal)) {
      if (event.type !== "stop") {
        yield event;
        continue;
      }
      stop = event;
      pause = event.reason === "error" && retries < policy.maxRetries ? retryDelay(event.error, retries, policy, random) : undefined;
      // Passed on at once: the provider may still have a connection to close or a client to stop.
      yield pause === undefined ? event : { ...event, retryInMs: pause };
    }
    if (!stop) throw new Error(`provider ${provider.id} broke its contract: no stop`);
    if (pause === undefined) return;
    await sleep(pause, signal, time); // a cancelled pause ends in one more attempt, which sends nothing and reports `aborted`
  }
}

/** Exponential with jitter, but never sooner than the provider asked. `undefined`: do not retry. */
export function retryDelay(failure: ProviderFailure, retries: number, policy: RetryPolicy, random: () => number): number | undefined {
  if (!failure.retryable) return undefined;
  const { retryAfterMs = 0 } = failure;
  if (retryAfterMs > policy.maxRetryAfterMs) return undefined;
  const backoff = Math.min(policy.maxMs, policy.baseMs * 2 ** retries) * (0.5 + random() / 2);
  // Everyone who was refused gets the same `retry-after`, so the jitter goes on top of it.
  return Math.round(retryAfterMs > 0 ? Math.max(backoff, retryAfterMs + policy.baseMs * random()) : backoff);
}

function sleep(ms: number, signal: AbortSignal | undefined, time: Pick<Time, "after">): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      cancel();
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const cancel = time.after(ms, done);
    signal?.addEventListener("abort", done, { once: true });
  });
}

export interface ModelResponse {
  attempt: number;
  stop: Finished;
  model: string;
  family: string;
  familyDeclared?: true;
  responseId?: string;
  text: string;
  reasoning: string;
  toolCalls: ToolCall[];
  discarded: DiscardedCall[];
  raw: string;
  native?: NativeTurn;
}

export type Collected =
  | { ok: true; response: ModelResponse; usage: Usage | undefined; spent: Usage }
  | { ok: false; error: ProviderFailure; attempt: number; raw?: string; usage: Usage | undefined; spent: Usage };

type Meta = Omit<Extract<StreamEvent, { type: "response_meta" }>, "type">;

/**
 * Puts a call together from its events. Give each one to `add`; the last `stop` returns the whole. `usage` belongs to the
 * last attempt, `spent` to all of them, as far as the provider reported any.
 */
export class Collector {
  #attempt = 1;
  #parts = { text: "", reasoning: "", toolCalls: [] as ToolCall[], discarded: [] as DiscardedCall[] };
  #meta: Meta = { model: "unknown", family: "unknown" };
  #usage: Usage | undefined;
  #spent = NO_USAGE;

  /** Who answers the present attempt, as far as that is known. */
  get meta(): Meta { return this.#meta; }
  /** Tokens of the present attempt so far. */
  get usage(): Usage | undefined { return this.#usage; }
  get spent(): Usage { return this.#spent; }

  add(event: ResponseEvent): Collected | undefined {
    switch (event.type) {
      case "attempt":
        // Nothing of an earlier attempt is left, its model included.
        this.#attempt = event.attempt;
        this.#parts = { text: "", reasoning: "", toolCalls: [], discarded: [] };
        this.#meta = { model: "unknown", family: "unknown" };
        this.#usage = undefined;
        return undefined;
      case "response_meta": { const { type: _, ...meta } = event; this.#meta = meta; return undefined; }
      case "text_delta": this.#parts.text += event.text; return undefined;
      case "reasoning_delta": this.#parts.reasoning += event.text; return undefined;
      case "tool_call": this.#parts.toolCalls.push(event.call); return undefined;
      case "tool_call_discarded": this.#parts.discarded.push(event.call); return undefined;
      case "usage": this.#usage = event.usage; return undefined;
      case "stop": {
        if (this.#usage) this.#spent = addUsage(this.#spent, this.#usage);
        if (event.retryInMs !== undefined) return undefined;
        const [attempt, usage, spent] = [this.#attempt, this.#usage, this.#spent];
        if (event.reason === "error") return { ok: false, error: event.error, attempt, ...(event.raw !== undefined && { raw: event.raw }), usage, spent };
        return { ok: true, response: { attempt, stop: event.reason, ...this.#meta, ...this.#parts, raw: event.raw, ...(event.native && { native: event.native }) }, usage, spent };
      }
    }
  }
}

/** Reads a stream to its end. */
export async function collect(events: AsyncIterable<ResponseEvent>, observe?: (event: ResponseEvent) => void | Promise<void>): Promise<Collected> {
  const collector = new Collector();
  for await (const event of events) {
    await observe?.(event);
    const whole = collector.add(event);
    if (whole) return whole;
  }
  throw new Error("the stream ended without a stop");
}
