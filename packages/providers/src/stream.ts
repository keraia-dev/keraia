// SPDX-License-Identifier: AGPL-3.0-only

// The contract of one attempt, enforced in one place for every provider: it never throws, ends with
// exactly one `stop`, stops at once when cancelled, names the answering model or says `unknown`, and
// takes no answer that cannot be one to the request.

import { Usage, check } from "@keraia/schema";
import { Failure, hider, privateParts } from "./failure.ts";
import { type Lowered, lower } from "./lower.ts";
import { capabilitiesOf, identify } from "./models.ts";
import { parseJson } from "./schema.ts";
import { type Time, systemTime } from "./time.ts";
import type { Finished, ModelConfig, Provider, StopEvent, StreamEvent } from "./types.ts";

type FinishedStop = Exclude<StopEvent, { reason: "error" }>;
/** What an adapter yields: it reports the model as the response named it, or not at all. Failures are thrown. */
export type RawEvent = Exclude<StreamEvent, { type: "response_meta" } | StopEvent> | FinishedStop | { type: "response_meta"; model?: string | undefined; responseId?: string | undefined };

/** Calls `alive` for every sign of life, also for one that brings no event: a long thought shows nothing but pings. */
export type Adapter = (request: Lowered["request"], signal: AbortSignal, alive: () => void) => AsyncIterable<RawEvent>;

/** How long a response may be silent. */
export interface Patience {
  /** Before its first byte. Local models may read a long prompt for minutes before that. */
  firstByteMs: number;
  /** Between two bytes. */
  gapMs: number;
}
export interface StreamOptions {
  /** `timeouts` in the configuration of the model wins. */
  patience?: Partial<Patience>;
  time?: Time;
}

const PATIENCE: Patience = { firstByteMs: 120_000, gapMs: 60_000 };
/** A client starts up, is rehearsed first, and does not pass on the signs of life of its server. */
const PATIENCE_WITH_CLIENTS: Patience = { firstByteMs: 600_000, gapMs: 600_000 };
/** Signs of life without a single event, such as pings, are not enough for ever. */
const WITHOUT_EVENTS_MS = 3_600_000;
/** How long a cancelled adapter may take to close its connection or stop its process. */
const CLOSE_MS = 5_000;

/** `secret` is the key in use; no event leaves with it inside, not even one a server echoed. */
export function defineProvider(config: ModelConfig, adapter: Adapter, { patience, time = systemTime, secret }: StreamOptions & { secret?: string | undefined } = {}): Provider {
  const capabilities = capabilitiesOf(config);
  const { first_byte_s, gap_s } = config.timeouts ?? {};
  const limits: Patience = {
    ...(config.provider.endsWith("-cli") ? PATIENCE_WITH_CLIENTS : PATIENCE), ...patience,
    ...(first_byte_s !== undefined && { firstByteMs: first_byte_s * 1_000 }), ...(gap_s !== undefined && { gapMs: gap_s * 1_000 }),
  };
  return { id: config.provider, model: config.model, family: identify(config, config.model).family, capabilities, stream: (request, signal) => attempt(config, () => lower(request, capabilities), adapter, { limits, time, secret }, signal) };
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

interface Terms { limits: Patience; time: Time; secret: string | undefined }

async function* attempt(config: ModelConfig, prepare: () => Lowered, adapter: Adapter, { limits, time, secret }: Terms, signal: AbortSignal | undefined): AsyncGenerator<StreamEvent, void, undefined> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  let source: AsyncIterator<RawEvent> | undefined;
  let begun = false;
  let heard = 0;
  const alive = () => { begun = true; heard = time.monotonic(); };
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
      heard = time.monotonic(); // while the consumer was busy nobody listened
      const next = await patiently(unlessAborted(source.next(), controller.signal), time, () => ({ heard, limit: begun ? limits.gapMs : limits.firstByteMs }));
      begun = true;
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
    const hide = hider(secret, config.alias, ...privateParts(config.base_url));
    yield { type: "stop", reason: "error", error: { ...failed.failure, detail: hide(failed.failure.detail) }, ...(failed.raw !== undefined && { raw: hide(failed.raw) }) };
  } finally {
    signal?.removeEventListener("abort", abort);
    controller.abort();
    await close(source, time);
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

/**
 * Gives up on `pending` when it has been silent for too long. After a sleep of the machine the timer comes first and what
 * had arrived in the meantime second, so that gets its turn before the verdict.
 */
function patiently<T>(pending: Promise<T>, time: Time, silence: () => { heard: number; limit: number }): Promise<T> {
  const end = time.monotonic() + Math.max(WITHOUT_EVENTS_MS, silence().limit);
  return new Promise((resolve, reject) => {
    let over = false;
    let cancel = () => {};
    const finish = () => { over = true; cancel(); };
    pending.then(resolve, reject).finally(finish);
    const left = () => Math.min(silence().heard + silence().limit, end) - time.monotonic();
    const listen = () => {
      if (left() > 0) return void (cancel = time.after(left(), listen));
      time.turn().then(() => {
        if (over) return;
        if (left() > 0) return listen();
        finish();
        const { limit } = silence();
        reject(new Failure("timeout", `nothing arrived for ${Math.round(limit / 1000)} s; for a model that needs longer set \`timeouts\` under [models] in keraia.toml`));
      }, reject);
    };
    listen();
  });
}

function close(source: AsyncIterator<RawEvent> | undefined, time: Time): Promise<void> {
  return new Promise((resolve) => {
    if (!source?.return) return resolve();
    const cancel = time.after(CLOSE_MS, resolve);
    Promise.resolve(source.return()).then(() => {}, () => {}).then(() => { cancel(); resolve(); });
  });
}

/** A call counts only when the response is complete and ended in order to call tools. Without `json` its arguments were cut off. */
export function toolEvent({ id, name, json }: { id: string; name: string; json: string | undefined }, stop: Finished): RawEvent {
  if (stop !== "tool_use") return { type: "tool_call_discarded", call: { id, name, reason: stop === "refusal" ? "refused" : "truncated" } };
  const parsed = parseJson(json ?? "");
  return parsed.ok ? { type: "tool_call", call: { id, name, arguments: parsed.value } } : { type: "tool_call_discarded", call: { id, name, reason: "invalid_json" } };
}

/** Every call needs an ID that no other call of the response has: its result is matched by it. */
export function withOwnIds<T extends { id: string }>(calls: readonly T[]): T[] {
  const taken = new Set<string>();
  return calls.map((call, index) => {
    let id = call.id || `call-${index}`;
    while (taken.has(id)) id += `-${index}`;
    taken.add(id);
    return { ...call, id };
  });
}

/** What a word of a protocol means here. Words that nobody has decided on, or that mean no usable answer, give nothing. */
export const meaning = (table: Readonly<Record<string, Finished | undefined>>, word: string): Finished | undefined => (Object.hasOwn(table, word) ? table[word] : undefined);

const promptTokens = ({ input, cacheRead, cacheWrite }: Usage): number => input + cacheRead + cacheWrite;

export const NO_USAGE: Usage = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export function addUsage(a: Usage, b: Usage): Usage {
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite };
}
