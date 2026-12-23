// SPDX-License-Identifier: AGPL-3.0-only

// The contract of one attempt, enforced in one place for every provider: it never throws, ends with
// exactly one `stop`, stops at once when cancelled, names the answering model or says `unknown`, and
// takes no answer that cannot be one to the request.

import { Usage, check } from "@keraia/schema";
import { Failure } from "./failure.ts";
import { type Lowered, lower } from "./lower.ts";
import { capabilitiesOf, identify } from "./models.ts";
import { parseJson } from "./schema.ts";
import type { Finished, ModelConfig, Provider, StopEvent, StreamEvent } from "./types.ts";

type FinishedStop = Exclude<StopEvent, { reason: "error" }>;
/** What an adapter yields: it reports the model as the response named it, or not at all. Failures are thrown. */
export type RawEvent = Exclude<StreamEvent, { type: "response_meta" } | StopEvent> | FinishedStop | { type: "response_meta"; model?: string | undefined; responseId?: string | undefined };

/** Calls `alive` for every sign of life, also for one that brings no event: a long thought shows nothing but pings. */
export type Adapter = (request: Lowered["request"], signal: AbortSignal, alive: () => void) => AsyncIterable<RawEvent>;

export interface StreamOptions {
  /** Longest silence in a response. Local models may read a long prompt for minutes before the first token. */
  idleTimeoutMs?: number;
}

const IDLE_TIMEOUT_MS = 600_000;
/** Signs of life without a single event count for this many times the longest silence, so an hour. */
const PATIENCE = 6;
/** How long a cancelled adapter may take to close its connection or stop its process. */
const CLOSE_MS = 5_000;

/** `secret` is the key in use; no event leaves with it inside, not even one a server echoed. */
export function defineProvider(config: ModelConfig, adapter: Adapter, { idleTimeoutMs = IDLE_TIMEOUT_MS, secret }: StreamOptions & { secret?: string | undefined } = {}): Provider {
  const capabilities = capabilitiesOf(config);
  return { id: config.provider, model: config.model, capabilities, stream: (request, signal) => attempt(config, () => lower(request, capabilities), adapter, idleTimeoutMs, secret, signal) };
}

/** Deltas can cut the key in two, so the end of a text that could be its beginning waits for the rest. */
async function* conceal(events: AsyncIterable<RawEvent>, secret: string): AsyncGenerator<RawEvent> {
  const held = { reasoning_delta: "", text_delta: "" };
  for await (const event of events) {
    if (event.type === "text_delta" || event.type === "reasoning_delta") {
      const text = (held[event.type] + event.text).replaceAll(secret, REDACTED);
      let end = Math.min(text.length, secret.length - 1);
      while (!secret.startsWith(text.slice(text.length - end))) end -= 1;
      held[event.type] = text.slice(text.length - end);
      if (end < text.length) yield { ...event, text: text.slice(0, text.length - end) };
      continue;
    }
    if (event.type === "stop") for (const type of ["reasoning_delta", "text_delta"] as const) if (held[type] !== "") yield { type, text: held[type] };
    const text = JSON.stringify(event);
    yield text.includes(secret) ? JSON.parse(text.replaceAll(secret, REDACTED)) as RawEvent : event;
  }
}

const REDACTED = "[redacted]";

async function* attempt(config: ModelConfig, prepare: () => Lowered, adapter: Adapter, idleTimeoutMs: number, secret: string | undefined, signal: AbortSignal | undefined): AsyncGenerator<StreamEvent, void, undefined> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  let source: AsyncIterator<RawEvent> | undefined;
  let heard = 0;
  const alive = () => { heard = performance.now(); };
  const names = new Set<string | undefined>();
  const calls: StreamEvent[] = [];
  let usage: Usage | undefined;
  try {
    // Checked here so that a cancelled request sends nothing.
    if (signal?.aborted) throw new Failure("aborted", "cancelled before anything was sent");
    const lowered = prepare();
    const events = lowered.lift(adapter(lowered.request, controller.signal, alive));
    source = (secret ? conceal(events, secret) : events)[Symbol.asyncIterator]();
    for (;;) {
      alive();
      const next = await patiently(unlessAborted(source.next(), controller.signal), idleTimeoutMs, () => heard);
      if (next.done) throw new Failure("transport", "the stream ended before the response was complete");
      const event = next.value;
      if (event.type === "response_meta") {
        // Under two names nobody can say which model wrote what.
        names.add(event.model);
        yield { type: "response_meta", ...identify(config, names.size === 1 ? event.model : undefined), ...(event.responseId && { responseId: event.responseId }) };
      } else if (event.type === "usage") {
        // A report the ledger could not hold is no report, and neither is one of a prompt without tokens.
        if (!check(Usage, event.usage).ok || promptTokens(event.usage) === 0) continue;
        usage = event.usage;
        yield event;
      } else if (event.type === "tool_call" || event.type === "tool_call_discarded") calls.push(event);
      else if (event.type !== "stop") yield event;
      else {
        if (names.size === 0) yield { type: "response_meta", ...identify(config, undefined) };
        mustFit(event, calls.length > 0, lowered, usage, config);
        yield* calls;
        yield event;
        return;
      }
    }
  } catch (error) {
    // Only our own failures carry a message: a foreign one might quote a key or a prompt.
    const failed = signal?.aborted ? new Failure("aborted", "cancelled") : error instanceof Failure ? error : new Failure("transport", `unexpected ${error instanceof Error ? error.name : typeof error} while reading the response`);
    const clean = (text: string) => (secret ? text.replaceAll(secret, REDACTED) : text);
    yield { type: "stop", reason: "error", error: { ...failed.failure, detail: clean(failed.failure.detail) }, ...(failed.raw !== undefined && { raw: clean(failed.raw) }) };
  } finally {
    signal?.removeEventListener("abort", abort);
    controller.abort();
    await close(source);
  }
}

/** A complete answer can still be none to this request. */
function mustFit({ reason, raw }: FinishedStop, called: boolean, { mayCall, leastRead }: Lowered, usage: Usage | undefined, config: ModelConfig): void {
  if (reason === "tool_use" && !(mayCall && called)) throw new Failure("malformed_output", called ? "the model called a tool that nobody offered" : "the model ended in order to call a tool, but there is no call", { raw });
  // Ollama cuts a prompt that does not fit, or drops its beginning while the model writes, and answers
  // all the same. The vendors' own servers refuse it, and nobody can say how they count.
  if (!usage || config.base_url === undefined) return;
  const read = promptTokens(usage);
  if (read < leastRead) throw new Failure("invalid_request", `the server read only ${read} tokens of a prompt that has at least ${leastRead}: give the model a larger context window there`, { raw });
  const { context_window } = capabilitiesOf(config);
  if (read + usage.output > context_window) {
    throw new Failure("invalid_request", `prompt and answer have ${read + usage.output} tokens, more than the context window of ${context_window}, so the server may have dropped a part of the prompt; if the window is larger, declare context_window under [models] in keraia.toml`, { raw });
  }
}

/** Gives up on `pending` as soon as `signal` fires, or at once if it already has. */
export function unlessAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancelled = () => reject(new Failure("aborted", "cancelled"));
    if (signal.aborted) cancelled();
    signal.addEventListener("abort", cancelled, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancelled));
  });
}

/** Gives up on `pending` after a silence of `idleTimeoutMs`, counted from the last sign of life. */
function patiently<T>(pending: Promise<T>, idleTimeoutMs: number, heard: () => number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const end = performance.now() + PATIENCE * idleTimeoutMs;
  const silence = new Promise<never>((_, reject) => {
    const listen = () => {
      const left = Math.min(heard() + idleTimeoutMs, end) - performance.now();
      if (left > 0) timer = setTimeout(listen, left);
      else reject(new Failure("timeout", `nothing arrived for ${Math.round(idleTimeoutMs / 1000)} s`));
    };
    listen();
  });
  return Promise.race([pending, silence]).finally(() => clearTimeout(timer));
}

async function close(source: AsyncIterator<RawEvent> | undefined): Promise<void> {
  if (!source?.return) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => { timer = setTimeout(resolve, CLOSE_MS); });
  await Promise.race([Promise.resolve(source.return()).then(() => {}, () => {}), limit]);
  clearTimeout(timer);
}

/** A call counts only when the response is complete and ended in order to call tools. */
export function toolEvent({ id, name, json }: { id: string; name: string; json: string }, stop: Finished): RawEvent {
  if (stop !== "tool_use") return { type: "tool_call_discarded", call: { id, name, reason: stop === "refusal" ? "refused" : "truncated" } };
  const parsed = parseJson(json === "" ? "{}" : json);
  return parsed.ok ? { type: "tool_call", call: { id, name, arguments: parsed.value } } : { type: "tool_call_discarded", call: { id, name, reason: "invalid_json" } };
}

const promptTokens = ({ input, cacheRead, cacheWrite }: Usage): number => input + cacheRead + cacheWrite;

export const NO_USAGE: Usage = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export function addUsage(a: Usage, b: Usage): Usage {
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite };
}
