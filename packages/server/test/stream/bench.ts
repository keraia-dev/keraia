// SPDX-License-Identifier: AGPL-3.0-only

// The feed alone, over a ledger that a test writes event by event. Nothing of the other modules runs here, so a test can
// do what they never would: announce events late, twice or in another order, lose a text, or hold the disk.

import { createHash } from "node:crypto";
import { type Projection, foldEvents } from "@keraia/kernel/core";
import type { EventData, EventType, LedgerEvent, Sha256, Ulid } from "@keraia/schema";
import type { ServerStatus, StreamFrame } from "../../src/contract/index.ts";
import { LIMITS, type Limits } from "../../src/limits.ts";
import { type DurableBatch, type Feed, type History, type Leaving, type Module, type State, cursorOf } from "../../src/ports/index.ts";
import { createStream } from "../../src/stream/feed.ts";
import { type TestSeams, testSeams } from "../support/seams.ts";
import { StreamReader } from "../support/stream.ts";

export const ulid = (n: number): Ulid => `01JE${String(n).padStart(22, "0")}`;
export const SESSION = ulid(2);
export const KERNEL = { kind: "kernel", version: "0.1.0" } as const;
export const PERSON = { kind: "human", username: "reader" } as const;
export const hashOf = (text: string): Sha256 => `sha256:${createHash("sha256").update(text).digest("hex")}`;

export interface Draft<T extends EventType = EventType> { type: T; data: EventData<T>; actor?: LedgerEvent["actor"]; session?: Ulid; command?: string }
export const draft = <T extends EventType>(type: T, data: EventData<T>, more: Omit<Draft<T>, "type" | "data"> = {}): Draft<T> => ({ type, data, session: SESSION, ...more });

/** Events of any kind, chained, with states folded by the kernel. `events` may be shared with a real ledger. */
export class ScriptedLedger implements History {
  readonly events: LedgerEvent[];
  readonly #folded = new Map<object, { state: object; next: number }>();
  readonly #listeners: ((batch: DurableBatch) => void)[] = [];
  /** How often history was read, and from where. */
  readonly reads: number[] = [];

  constructor(events: LedgerEvent[] = []) {
    this.events = events;
  }

  get head() { const { seq, hash } = this.events.at(-1)!; return { seq, hash }; }
  get bytes() { return 0; }
  readonly state: State = {
    ...({} as Pick<State, "head">),
    of: <S extends object>(projection: Projection<S>): Readonly<S> => {
      const view = this.#folded.get(projection) ?? { state: projection.init(), next: 0 };
      foldEvents(this.events.slice(view.next), projection, view.state as S);
      this.#folded.set(projection, { state: view.state, next: this.events.length });
      return view.state as S;
    },
  };

  read<T>(build: (state: State) => T): T { return build(Object.assign(Object.create(this.state) as State, { of: this.state.of, head: this.head })); }
  find(cursor: string) { return this.events.find((event) => cursorOf(event) === cursor); }
  after(seq: number, maxBytes: number): readonly LedgerEvent[] {
    this.reads.push(seq);
    let end = seq + 1;
    for (let bytes = 0; end < this.events.length && (end === seq + 1 || bytes < maxBytes); end++) bytes += maxBytes === Infinity ? 0 : JSON.stringify(this.events[end]).length;
    return this.events.slice(seq + 1, end);
  }
  command() { return undefined; }

  /** Writes without saying so. */
  write(...drafts: Draft[]): LedgerEvent[] {
    const written = drafts.map(({ type, data, actor = KERNEL, session, command }, index) => {
      const seq = this.events.length;
      const prev = this.events.at(-1)?.hash ?? hashOf("genesis");
      const event = {
        v: 1, seq, prev, type, doc: null, hash: hashOf(`${prev}${JSON.stringify(data)}`), id: ulid(100_000 + seq), ts: "2026-12-03T10:00:00.000Z", actor, data, ...(session && { session }),
        ...(command && { command: { key: command, fingerprint: `hmac-sha256:${"0".repeat(64)}`, index, count: drafts.length } }),
      } as LedgerEvent;
      this.events.push(event);
      return event;
    });
    return written;
  }
  onDurable(listener: (batch: DurableBatch) => void): void { this.#listeners.push(listener); }
  announce(events: readonly LedgerEvent[]): void { for (const listener of this.#listeners) this.read((state) => listener({ events, state })); }
  /** As the writer does it: one command, written, then announced. */
  record(...drafts: Draft[]): LedgerEvent[] {
    const events = this.write(...drafts);
    this.announce(events);
    return events;
  }
}

/** Texts by hash. A missing one is a missing blob; `hold` keeps the next reader waiting. */
export class ScriptedBlobs {
  readonly texts = new Map<Sha256, string | Error>();
  #held: Promise<void> | undefined;
  put(text: string): { sha256: Sha256; class: "chat" } {
    const sha256 = hashOf(text);
    this.texts.set(sha256, text);
    return { sha256, class: "chat" };
  }
  hold(): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#held = promise;
    return resolve;
  }
  async read({ sha256 }: { sha256: Sha256 }): Promise<Uint8Array> {
    const held = this.#held;
    this.#held = undefined;
    await held;
    const text = this.texts.get(sha256) ?? new Error("missing");
    if (text instanceof Error) throw text;
    return new TextEncoder().encode(text);
  }
}

export const INITIAL: readonly Draft[] = [
  draft("project.initialized", { kind: "project", name: "bench", format: "keraia/ledger@1" }, { session: undefined as never }),
  draft("config.recorded", { config: {} as never, hash: hashOf("config") }, { session: undefined as never }),
];
/** An event that costs nothing. */
export const note = (n: number, size = 0): Draft<"handle.issued"> => draft("handle.issued", { handle: `q:${String(n).padStart(5, "0").slice(-5)}` as "q:00000", document: `doc-${"x".repeat(size)}`, target: { kind: "search", trace: ulid(1) } });

export interface Bench {
  readonly ledger: ScriptedLedger;
  readonly blobs: ScriptedBlobs;
  readonly seams: TestSeams;
  readonly feed: Feed;
  /** What `Life.yields` answers. */
  readonly load: { live: boolean };
  /** Without reading; for tests that look at the bytes. */
  respond(after?: string, options?: { signal?: AbortSignal; header?: string }): Response;
  open(after?: string): StreamReader;
  stop(why?: Leaving): Promise<void>;
  status(status: ServerStatus): void;
}

export function bench({ limits = {}, ledger = new ScriptedLedger(), blobs = new ScriptedBlobs(), seams = testSeams() }: { limits?: Partial<Limits>; ledger?: ScriptedLedger; blobs?: ScriptedBlobs; seams?: TestSeams } = {}): Bench {
  if (ledger.events.length === 0) ledger.write(...INITIAL);
  const changes: ((status: ServerStatus) => void)[] = [];
  const hooks: ((why: Leaving) => Promise<void> | void)[] = [];
  const load = { live: false };
  let status: ServerStatus = { state: "ready", warnings: [], upstreams: [] };
  const feed = createStream({
    clock: seams.clock, log: seams.log, steps: seams.steps, history: ledger, blobs, writer: ledger, limits: { ...LIMITS, ...limits }, project: ledger.events[0]!.id, instance: ulid(3), queries: { projection: "label@1+render@1" },
    life: { get status() { return status; }, onChange: (listener) => { changes.push(listener); }, onLeaving: (_stage, hook) => { hooks.push(hook); }, yields: () => load.live },
  });
  const respond: Bench["respond"] = (after, { signal = new AbortController().signal, header } = {}) => (feed as Module).routes!.streamEvents!.respond({
    params: { ...(after !== undefined && { after }) }, headers: new Headers(header === undefined ? {} : { "Last-Event-ID": header }), signal,
  }) as Response;
  return {
    ledger, blobs, seams, feed, load, respond,
    open(after = "start") {
      const abort = new AbortController();
      return new StreamReader(respond(after, { signal: abort.signal }).body!, abort, after);
    },
    async stop(why = "stopping") { await Promise.all(hooks.map((hook) => hook(why))); },
    status(next) {
      status = next;
      for (const change of changes) change(next);
    },
  };
}

/** The cursor of an event. */
export const at = (ledger: ScriptedLedger, seq: number): string => cursorOf(ledger.events[seq]!);
export const seqs = (frames: readonly StreamFrame[]): number[] => frames.flatMap((frame) => (frame.event === "ledger" ? [frame.data.seq] : []));
export const upTo = (last: number, first = 0): number[] => Array.from({ length: last - first + 1 }, (_, index) => first + index);
/** Lets everything run that can run without the clock. */
export const settle = async (turns = 5): Promise<void> => { for (let turn = 0; turn < turns; turn++) await new Promise((resolve) => { setImmediate(resolve); }); };

/** A generator call of the bench session: the events around its text. */
export const calls = {
  start: (call: Ulid, attempt = 1, session = SESSION): Draft => draft("model.requested", { call, attempt, role: "generator", provider: "faux", model: "gen-1", family: "faux/a", params: { sha256: hashOf("params"), class: "model_traffic", sources: [] } }, { session }),
  end: (call: Ulid, attempt = 1, session = SESSION): Draft => draft("model.responded", { call, attempt, outcome: "ok", stop: "end", model: "gen-1", family: "faux/a", raw: { sha256: hashOf("raw"), class: "model_traffic", sources: [] } }, { session }),
  fail: (call: Ulid, attempt = 1, session = SESSION): Draft => draft("model.responded", { call, attempt, outcome: "error", error: "transport" }, { session }),
};
/** The live text a client has of an attempt, put together as events.md 6 says; fails on a gap. */
export function textOf(frames: readonly StreamFrame[], call: Ulid, attempt = 1): string {
  let text = "";
  for (const frame of frames) {
    if (frame.event !== "delta" || frame.data.call !== call || frame.data.attempt !== attempt) continue;
    if (frame.data.offset === 0) text = "";
    if ([...text].length !== frame.data.offset) throw new Error(`a delta at ${frame.data.offset}, but the client has ${[...text].length} code points`);
    text += frame.data.text;
  }
  return text;
}
/** Limits with another number of streams. */
export const streams = (count: number): Partial<Limits> => ({ published: { ...LIMITS.published, streams: count } });

/** Reads piece by piece and looks only at the order of the events, for tests with more of them than can be checked one by one. */
export class FastReader {
  readonly events = new Set<string>();
  last = -1;
  count = 0;
  readonly #reader: { read(): Promise<{ done: boolean; value?: Uint8Array | undefined }>; cancel(): Promise<void> };
  #rest = "";

  constructor(body: ReadableStream<Uint8Array>, from = -1) {
    this.#reader = body.getReader();
    this.last = from;
  }

  /** Takes the next piece and returns its size, or 0 at the end. */
  async read(): Promise<number> {
    const { done, value } = await this.#reader.read();
    if (done || !value) return 0;
    const lines = (this.#rest + Buffer.from(value).toString("utf8")).split("\n");
    this.#rest = lines.pop()!;
    for (const line of lines) {
      if (line.startsWith("event: ")) this.events.add(line.slice(7));
      if (!line.startsWith("id: ")) continue;
      const seq = Number.parseInt(line.slice(4), 10);
      if (seq !== this.last + 1) throw new Error(`event ${seq} after ${this.last}`);
      this.last = seq;
      this.count++;
    }
    return value.length;
  }
  cancel(): Promise<void> { return this.#reader.cancel(); }
}
