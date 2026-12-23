// SPDX-License-Identifier: AGPL-3.0-only

// Keeps a client of a vendor in step with our loop (docs/agents/design.md, section 2). The client runs an agent loop of its
// own and remembers the conversation; what counts is the one in our ledger. So a client session goes on only when the next
// request begins with exactly what the client has seen. In every other case it is ended, and a new one gets the whole
// conversation as one text. That one rule covers a new epoch, a branch, a restart, an edit and an interrupted step.

import { createHash } from "node:crypto";
import { asPrompt } from "../envelope.ts";
import { Failure } from "../failure.ts";
import { type Adapter, type RawEvent, besides, unlessAborted } from "../stream.ts";
import { type Time, systemTime } from "../time.ts";
import type { Message, ToolCall, ToolResult } from "../types.ts";
import type { AgentLink, OpenLink, Opening, Release } from "./link.ts";

export interface ConverseOptions {
  time: Time;
  /** A client session that nobody has used for so long is ended. The next step is a new beginning, and the loop does not notice. */
  idleMs?: number;
  mostOpen?: number;
  /** The open sessions that `mostOpen` counts: all of this process, unless said otherwise. */
  among?: Set<Seat> | undefined;
}

const IDLE_MS = 30 * 60_000;
/** One that waits takes about 100 MB as a process of its own. */
const MOST_OPEN = 4;
const everyone = new Set<Seat>();

/** The adapter for requests with tools. */
export function converse(open: OpenLink, { time, idleMs = IDLE_MS, mostOpen = MOST_OPEN, among = everyone }: ConverseOptions): Adapter {
  const seats = new Map<string | symbol, Seat>();
  /** Requests that a client has sent by itself and no answer has brought to the ledger yet, for each conversation. */
  const owed = new Map<string | symbol, number>();
  const owe = (key: string | symbol, count: number) => { if (count > 0) owed.set(key, (owed.get(key) ?? 0) + count); };
  const collect = (key: string | symbol): number => {
    const count = owed.get(key) ?? 0;
    owed.delete(key);
    return count;
  };

  return async function* (request, signal, alive) {
    // Without a name nobody can come back to it.
    const key = request.cacheKey ?? Symbol("once");
    const opening = openingOf(request);
    let seat = seats.get(key);
    let release = seat?.continuation(opening, request.messages);
    if (!seat || !release) {
      // Never two for one conversation. This one may still be answering a request that nobody waits for any more.
      if (seat) await unlessAborted(seat.end(), signal);
      makeRoom(among, mostOpen);
      const mine = new Seat(opening, (left) => {
        among.delete(mine);
        if (seats.get(key) === mine) seats.delete(key);
        owe(key, left);
      });
      among.add(mine);
      seats.set(key, mine);
      try {
        await mine.begin(open, signal);
      } catch (error) {
        await mine.end();
        throw error;
      }
      [seat, release] = [mine, { text: asTranscript(request.messages) }];
    }

    // Everything after `stop` belongs to nobody: whoever reads this ends the attempt there, and cancels its signal.
    let isSettled = false;
    try {
      for await (const event of seat.next(release, signal, alive)) {
        if (event.type !== "stop") {
          yield event;
          continue;
        }
        const goesOn = typeof key === "string" && !signal.aborted && seat.settle(request.messages, event.reason);
        if (!goesOn) await seat.end();
        isSettled = true;
        if (goesOn) {
          seat.rest(time, idleMs);
          makeRoom(among, mostOpen + 1);
        }
        const unasked = (event.unasked ?? 0) + collect(key);
        yield { ...event, ...(unasked > 0 && { unasked }) };
        return;
      }
      throw new Failure("transport", "the client ended before its answer was complete");
    } catch (error) {
      isSettled = true;
      await seat.end();
      // Nobody reads the end of an attempt that was cancelled, so what it owes waits for the next answer.
      if (signal.aborted) throw error;
      throw besides(seat.wasReplaced(error) ? new Failure("transport", "the conversation went on with another request") : (error as Error), collect(key));
    } finally {
      if (!isSettled) await seat.end();
    }
  };
}

/** Ends those that have waited longest until one more fits. One that is answering is never ended for that. */
function makeRoom(among: Set<Seat>, most: number): void {
  const waiting = [...among].filter(({ since }) => since !== undefined).sort((a, b) => a.since! - b.since!);
  for (const seat of waiting.slice(0, Math.max(0, among.size + 1 - most))) void seat.end();
}

const openingOf = ({ model, system, tools, effort, maxOutput }: Parameters<Adapter>[0]): Opening => ({ model, system, tools, maxOutput, ...(effort && { effort }) });

let turns = 0;

/** One client session, and what its client has seen. */
class Seat {
  readonly #opening: Opening;
  readonly #ended: (unasked: number) => void;
  readonly #stop = new AbortController();
  #link: AgentLink | undefined;
  #seen: string[] = [];
  /** The calls of its last answer. */
  #due: readonly string[] = [];
  #said: { text: string; calls: ToolCall[]; isLoose: boolean } = { text: "", calls: [], isLoose: false };
  #closing: Promise<void> | undefined;
  #cancel = () => {};
  /** Its place among those that wait, or nothing while it is answering. */
  since: number | undefined;

  constructor(opening: Opening, ended: (unasked: number) => void) { [this.#opening, this.#ended] = [opening, ended]; }

  async begin(open: OpenLink, signal: AbortSignal): Promise<void> {
    const link = await open(this.#opening, AbortSignal.any([signal, this.#stop.signal]));
    this.#link = link;
    if (this.#closing) await link.close();
  }

  /** What to hand over if the conversation goes on exactly from what the client has seen. */
  continuation(opening: Opening, messages: readonly Message[]): Release | undefined {
    if (this.since === undefined || this.#closing || !this.#link?.isUsable || print(opening) !== print(this.#opening)) return undefined;
    if (messages.length <= this.#seen.length || this.#seen.some((one, i) => one !== print(plain(messages[i]!)))) return undefined;
    const [first, ...rest] = messages.slice(this.#seen.length) as [Message, ...Message[]];
    if (this.#due.length === 0) {
      const texts = [first, ...rest].flatMap((message) => (message.role === "user" ? [message.text] : []));
      return texts.length === rest.length + 1 ? { text: texts.join(BETWEEN) } : undefined;
    }
    // Only notes of the kernel may follow. What a person wrote in the middle of a turn the client would put in words of its own.
    if (first.role !== "tool" || !isSame(first.results.map(({ id }) => id), this.#due) || !rest.every((message) => message.role === "user" && message.aside)) return undefined;
    const notes = rest.flatMap((message) => (message.role === "user" ? [message.text] : []));
    const last = first.results.length - 1;
    return { results: first.results.map((result, i): ToolResult => (i === last ? { ...result, text: [result.text, ...notes].join(BETWEEN) } : result)) };
  }

  async *next(release: Release, signal: AbortSignal, alive: () => void): AsyncGenerator<RawEvent> {
    this.#cancel();
    this.since = undefined;
    this.#said = { text: "", calls: [], isLoose: false };
    for await (const event of this.#link!.next(release, AbortSignal.any([signal, this.#stop.signal]), alive)) {
      if (event.type === "text_delta") this.#said.text += event.text;
      else if (event.type === "tool_call") this.#said.calls.push(event.call);
      else if (event.type === "tool_call_discarded") this.#said.isLoose = true;
      yield event;
    }
  }

  /** Whether the session can be used again after this answer. If so, it has seen the messages and its own words. */
  settle(messages: readonly Message[], reason: string): boolean {
    const { text, calls, isLoose } = this.#said;
    if (!this.#link?.isUsable || this.#closing || isLoose || (reason === "tool_use" ? calls.length === 0 : reason !== "end" || calls.length > 0)) return false;
    // The client answers a call of a tool it does not know by itself.
    if (calls.some(({ name }) => !this.#opening.tools.some((tool) => tool.name === name))) return false;
    this.#seen = [...messages, { role: "assistant", text, toolCalls: calls } satisfies Message].map((message) => print(plain(message)));
    this.#due = calls.map(({ id }) => id);
    return true;
  }

  /** It waits from now on, and ends when nobody comes for so long. */
  rest(time: Time, idleMs: number): void {
    this.since = turns += 1;
    this.#cancel = later(time, idleMs, () => void this.end());
  }

  end(): Promise<void> {
    return this.#closing ??= (async () => {
      this.#cancel();
      this.since = undefined;
      this.#stop.abort();
      await this.#link?.close();
      this.#ended(this.#link?.unasked ?? 0);
    })();
  }

  /** It was ended from outside while it was answering. */
  wasReplaced(error: unknown): boolean { return this.#stop.signal.aborted && error instanceof Failure && error.failure.kind === "aborted"; }
}

const BETWEEN = "\n\n";
const isSame = (some: readonly string[], others: readonly string[]): boolean => JSON.stringify([...some].sort()) === JSON.stringify([...others].sort());

/** With the clock of the system the timer keeps nobody waiting who wants to end this program. */
function later(time: Time, ms: number, task: () => void): () => void {
  if (time !== systemTime) return time.after(ms, task);
  const timer = setTimeout(task, ms);
  timer.unref();
  return () => clearTimeout(timer);
}

/** Without what is only the provider's business, and with one way to say the same. */
function plain(message: Message): unknown {
  if (message.role === "user") return { user: message.text, aside: message.aside === true };
  if (message.role === "tool") return { results: message.results.map(({ id, text, isError = false }) => ({ id, text, isError })) };
  return { text: message.text, calls: (message.toolCalls ?? []).map(({ id, name, arguments: args }) => ({ id, name, args })) };
}
/** The same for the same content, whatever the order of its keys. */
const print = (value: unknown): string => createHash("sha256").update(JSON.stringify(value, (_, inner: unknown) => (inner !== null && typeof inner === "object" && !Array.isArray(inner) ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1))) : inner)) ?? "").digest("base64");

/**
 * The conversation as one text, for a client session that begins in the middle of it. One JSON object per line, so that no
 * text in it can pass for another line. A call is told as something that was done: in the form in which the vendors write
 * calls the model would go on to write them instead of making them.
 */
export function asTranscript(messages: readonly Message[]): string {
  if (messages.length === 1 && messages[0]!.role === "user") return asPrompt(messages);
  const ended = new Map(messages.flatMap((message) => (message.role === "tool" ? message.results.map((result) => [result.id, result] as const) : [])));
  const lines = messages.flatMap((message): object[] => {
    if (message.role === "tool") return [];
    if (message.role === "user") return [{ from: message.aside ? "program" : "user", text: message.text }];
    return [...(message.text === "" ? [] : [{ from: "you", text: message.text }]), ...(message.toolCalls ?? []).map(({ id, name, arguments: args }) => {
      const result = ended.get(id);
      return result ? { did: name, with: args, ...(result.isError ? { failed: result.text } : { result: result.text }) } : { did_not_run: name, with: args };
    })];
  });
  return [
    "This conversation has begun already. What was said and done in it follows, one JSON object per line: `from` tells who speaks, `did` names a tool that you have used, and `program` is the program you work in.",
    ...lines.map(asLine),
    "Go on from there. When you need a tool, call it.",
  ].join("\n");
}

/** Whatever some reader could take for the end of a line is written as JSON allows it. */
const asLine = (value: object): string => JSON.stringify(value).replace(/[\u0085\u2028\u2029]/g, (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, "0")}`);
