// SPDX-License-Identifier: AGPL-3.0-only

import type { LedgerPosition } from "@keraia/schema";
import type { StreamFrame } from "../contract/index.ts";
import { type Clock, cursorOf } from "../ports/index.ts";
import { encodeFrame } from "./encode.ts";
import { type AttemptText, BEGINNING, type Place } from "./live-text.ts";
import { type Ring, SLOW, type SharedFrame } from "./ring.ts";

/** What a connection needs from the feed. */
export interface Source {
  readonly head: LedgerPosition;
  readonly ring: Ring;
  /** Texts of the model calls in progress. */
  readonly texts: Iterable<AttemptText>;
  /** Events after `seq` as frames, or none at the end of the ledger. Waits for a place among those who read history. */
  replay(seq: number): Promise<readonly SharedFrame[]>;
  /**
   * Makes the connection live if it has everything up to the head, in one step: from the answer on, whatever is recorded
   * comes with the frames from number `next` on. `undefined` if something was recorded after `at`.
   */
  join(follower: Follower, at: LedgerPosition): Promise<{ next: number; present: readonly StreamFrame[] } | undefined>;
  /** The connection is not live any more. */
  part(follower: Follower): void;
}

export interface FollowerOptions {
  readonly source: Source;
  readonly clock: Clock;
  readonly heartbeatMs: number;
  /** A connection that takes nothing for this long is dead. */
  readonly stalledMs: number;
  /** About as much is made at once. */
  readonly batchBytes: number;
  readonly hello: StreamFrame;
  readonly from: LedgerPosition;
  readonly onEnd: () => void;
}

/**
 * One client. It has a place and no queue, so a slow client costs one batch of frames, and only the socket decides when
 * the next one is made. Everything runs on one thread: what happens without an `await` happens at one moment.
 */
export class Follower {
  readonly body: ReadableStream<Uint8Array>;
  readonly #o: FollowerOptions;
  #controller!: ReadableStreamDefaultController<Uint8Array>;
  /** Last ledger position handed to the socket. */
  #at: LedgerPosition;
  /** Number of the next shared frame, or `undefined` while it reads the ledger. */
  #next: number | undefined;
  /** How far it has read the texts in progress. */
  readonly #places = new Map<AttemptText, Place>();
  /** `handed`: the socket has not taken the last bytes. `history`: it waits for its turn or for the disk. `idle`: there is nothing to send. */
  #state: "handed" | "history" | "idle" = "handed";
  #wake: (() => void) | undefined;
  #heartbeatDue = false;
  #bye: "stopping" | "restarting" | undefined;
  #over = false;
  #cancelHeartbeat: () => void = () => {};
  #cancelStalled: () => void = () => {};

  constructor(options: FollowerOptions) {
    this.#o = options;
    this.#at = options.from;
    this.body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.#controller = controller;
        // Bun sends the head of the answer together with the first bytes of the body.
        controller.enqueue(encodeFrame(options.hello));
        this.#armHeartbeat();
        this.#armStalled();
      },
      pull: () => this.#pull(),
      cancel: () => this.#end(),
    // Nothing is made before the socket asks for it.
    }, { highWaterMark: 0 });
  }

  /** Something new may be there. */
  notify(): void {
    this.#wake?.();
    this.#wake = undefined;
  }

  /** Sends what a live client still has to get, then `bye`, then ends. Who reads history goes on from its cursor another time. */
  leave(reason: "stopping" | "restarting"): void {
    this.#bye = reason;
    if (this.#state === "history") this.#farewell(reason);
    else this.notify();
  }

  /** Ends without another word. */
  cut(): void {
    if (this.#over) return;
    this.#end();
    this.#close();
  }

  async #pull(): Promise<void> {
    this.#cancelStalled();
    try {
      for (;;) {
        const live = this.#next !== undefined;
        if (live) this.#state = "idle";
        else if (!this.#bye) this.#state = "history";
        const bytes = live ? this.#fromRing() : this.#bye ? [] : await this.#fromLedger();
        if (this.#over) return;
        this.#state = "idle";
        if (this.#heartbeatDue && (bytes.length > 0 || !this.#bye)) bytes.push(this.#heartbeat());
        if (bytes.length > 0) return this.#send(bytes);
        if (this.#next === undefined && !this.#bye) continue;
        if (this.#bye) return this.#farewell(this.#bye);
        await new Promise<void>((resolve) => { this.#wake = resolve; });
        if (this.#over) return;
      }
    } catch (error) {
      this.#end();
      throw error;
    }
  }

  async #fromLedger(): Promise<Uint8Array[]> {
    const { source } = this.#o;
    const frames = await source.replay(this.#at.seq);
    if (frames.length > 0) {
      this.#at = frames.at(-1)!.at!;
      return frames.map(({ bytes }) => bytes);
    }
    const joined = await source.join(this, this.#at);
    if (!joined) return [];
    this.#next = joined.next;
    return [{ event: "caught_up", data: { head: cursorOf(this.#at) } } as const, ...joined.present].map(encodeFrame);
  }

  /** Whatever a live connection still has to get; empty if there is nothing now. */
  #fromRing(): Uint8Array[] {
    const { source: { ring, texts }, batchBytes } = this.#o;
    const batch: Uint8Array[] = [];
    let size = 0;
    const add = (bytes: Uint8Array) => { batch.push(bytes); size += bytes.length; };
    for (; this.#next! < ring.end && size < batchBytes; this.#next!++) {
      if (this.#next! < ring.oldest) return this.#fallBehind();
      const frame = ring.at(this.#next!);
      if (!frame.at) {
        if (this.#needs(frame, this.#next!)) add(frame.bytes);
        continue;
      }
      // Recorded while this connection was still reading the ledger, and read there.
      if (frame.at.seq <= this.#at.seq) continue;
      // Not the next one. That cannot be, and if it is, the ledger has what is missing.
      if (frame.at.seq !== this.#at.seq + 1) return batch.length > 0 ? batch : this.#fallBehind();
      if (frame.ends) this.#finish(frame.ends, add);
      add(frame.bytes);
      this.#at = frame.at;
    }
    if (batch.length === 0) for (const text of texts) this.#read(text, add);
    return batch;
  }

  /** A slow client gets no progress, and of each state only the last one. */
  #needs({ subject, passing }: SharedFrame, number: number): boolean {
    const { ring } = this.#o.source;
    return ring.end - number <= SLOW || (!passing && (subject === undefined || ring.isLatest(subject, number)));
  }

  #read(text: AttemptText, add: (bytes: Uint8Array) => void): void {
    if (text.after > this.#at.seq) return;
    const part = text.frameAfter(this.#places.get(text) ?? BEGINNING);
    if (!part) return;
    this.#places.set(text, part.next);
    add(part.bytes);
  }

  /** The rest of a text whose end comes next. If that is more than one frame, the event with the whole text has to do. */
  #finish(text: AttemptText, add: (bytes: Uint8Array) => void): void {
    this.#read(text, (bytes) => { if (text.left(this.#places.get(text)!) === 0) add(bytes); });
    this.#places.delete(text);
  }

  #fallBehind(): Uint8Array[] {
    const { source } = this.#o;
    this.#next = undefined;
    this.#places.clear();
    source.part(this);
    return [encodeFrame({ event: "behind", data: { head: cursorOf(source.head) } })];
  }

  #send(batch: readonly Uint8Array[]): void {
    this.#enqueue(batch.length === 1 ? batch[0]! : Buffer.concat(batch));
    this.#state = "handed";
    this.#armStalled();
  }

  #farewell(reason: "stopping" | "restarting"): void {
    if (this.#over) return;
    this.#enqueue(encodeFrame({ event: "bye", data: { reason } }));
    this.#end();
    this.#close();
  }

  /** Behind the frames that were handed over, so that its position is one the client already has. */
  #heartbeat(): Uint8Array {
    this.#heartbeatDue = false;
    this.#armHeartbeat();
    return encodeFrame({ event: "heartbeat", data: { head: cursorOf(this.#at), at: new Date(this.#o.clock.now()).toISOString() } });
  }

  #armHeartbeat(): void {
    this.#cancelHeartbeat = this.#o.clock.after(this.#o.heartbeatMs, () => {
      this.#heartbeatDue = true;
      // A client that waits for its turn has to hear from us now, not when the turn comes.
      if (this.#state === "history" && this.#at.seq >= 0) this.#enqueue(this.#heartbeat());
      else if (this.#state === "idle") this.notify();
    });
  }

  #armStalled(): void {
    this.#cancelStalled = this.#o.clock.after(this.#o.stalledMs, () => this.cut());
  }

  /** The socket may be gone without a word, and this may run in a timer, where an exception would end the process. */
  #enqueue(bytes: Uint8Array): void {
    try {
      this.#controller.enqueue(bytes);
    } catch {
      this.#end();
    }
  }
  #close(): void {
    try {
      this.#controller.close();
    } catch {
      // Closed already.
    }
  }

  #end(): void {
    if (this.#over) return;
    this.#over = true;
    this.#cancelHeartbeat();
    this.#cancelStalled();
    this.#places.clear();
    this.#o.source.part(this);
    this.#o.onEnd();
    this.notify();
  }
}
