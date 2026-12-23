// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { CONTRACT, type StreamFrame } from "../../src/contract/index.ts";
import { LIMITS } from "../../src/limits.ts";
import { parseCursor } from "../../src/ports/index.ts";
import { checkFrame } from "./check.ts";
import { within } from "./wait.ts";

/** Only a live connection gets these. */
const LIVE_ONLY = new Set(["session", "job", "status", "delta", "progress"]);

type FrameOf<E extends StreamFrame["event"]> = Extract<StreamFrame, { event: E }>;

/** Follows a stream and checks every rule of docs/api/events.md that can be seen from one connection. */
export class StreamReader {
  /** Everything received so far. */
  readonly frames: StreamFrame[] = [];
  readonly #reader: { read(): Promise<{ done: boolean; value?: Uint8Array | undefined }> };
  readonly #abort: AbortController;
  #bytes = Buffer.alloc(0);
  #read = 0;
  #last: string;
  #live = false;

  constructor(body: ReadableStream<Uint8Array>, abort: AbortController, from: string) {
    this.#reader = body.getReader();
    this.#abort = abort;
    this.#last = from;
  }

  /** The next frame, or `undefined` when the server has ended the stream. */
  async next(): Promise<StreamFrame | undefined> {
    for (;;) {
      const end = this.#bytes.indexOf("\n\n");
      if (end !== -1) {
        const frame = this.#parse(this.#bytes.subarray(0, end + 2));
        this.#bytes = this.#bytes.subarray(end + 2);
        this.frames.push(frame);
        return frame;
      }
      const { done, value } = await within(this.#reader.read(), () => `no further frame after ${this.frames.map(({ event }) => event).join(", ")}`);
      if (done) {
        assert.equal(this.#bytes.length, 0, "the stream ends inside a frame");
        return undefined;
      }
      this.#bytes = Buffer.concat([this.#bytes, value!]);
    }
  }

  /** Reads up to the next frame of this kind and returns it. */
  async until<E extends StreamFrame["event"]>(event: E, wanted: (frame: FrameOf<E>) => boolean = () => true): Promise<FrameOf<E>> {
    for (;;) {
      const frame = await this.next();
      assert.ok(frame, `the stream ended before ${event}`);
      if (frame.event === event && wanted(frame as FrameOf<E>)) return frame as FrameOf<E>;
    }
  }

  /** Reads to the end of the stream. */
  async rest(): Promise<StreamFrame[]> {
    const from = this.frames.length;
    while (await this.next());
    return this.frames.slice(from);
  }

  get ledger(): FrameOf<"ledger">[] { return this.frames.filter((frame) => frame.event === "ledger"); }

  close(): void { this.#abort.abort(); }

  #parse(bytes: Buffer): StreamFrame {
    assert.ok(bytes.length <= LIMITS.published.frameBytes, `a frame of ${bytes.length} bytes`);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const [, event, id, data] = /^event: ([a-z_]+)\n(?:id: (.+)\n)?data: (.*)\n\n$/.exec(text) ?? [];
    assert.ok(event !== undefined && data !== undefined, `not a frame of the contract: ${JSON.stringify(text.slice(0, 200))}`);
    const frame = checkFrame({ event, ...(id !== undefined && { id }), data: JSON.parse(data) });
    this.#follow(frame);
    return frame;
  }

  #follow(frame: StreamFrame): void {
    assert.equal(frame.event === "hello", this.#read++ === 0, "hello is the first frame, once");
    assert.notEqual(this.frames.at(-1)?.event, "bye", "bye is the last frame");
    if (LIVE_ONLY.has(frame.event)) assert.ok(this.#live, `${frame.event} before caught_up`);
    switch (frame.event) {
      case "hello":
        assert.equal(frame.data.api, CONTRACT.api.split(".").slice(0, 2).join("."));
        break;
      case "ledger": {
        const { seq } = parseCursor(frame.id)!;
        assert.equal(seq, frame.data.seq, "the id names another event");
        assert.equal(seq, (parseCursor(this.#last)?.seq ?? -1) + 1, "a gap or a repetition");
        assert.ok(this.#live || frame.data.affected === undefined, "history has no affected");
        this.#last = frame.id;
        break;
      }
      case "caught_up":
        assert.equal(frame.data.head, this.#last, "caught_up names an event that did not arrive");
        this.#live = true;
        break;
      case "behind":
        this.#live = false;
        break;
      case "heartbeat":
        assert.equal(frame.data.head, this.#last, "the heartbeat names an event that did not arrive");
        break;
    }
  }
}
