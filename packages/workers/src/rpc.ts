// SPDX-License-Identifier: AGPL-3.0-only

// JSON-RPC 2.0 over stdio with one process, one request at a time. Whatever a worker prints is
// untrusted: anything but the answer to the open request ends the process.

import type { ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";

export const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;

/** Splits bytes at LF and at nothing else: U+2028 is text (Pi §6). */
export class LineReader {
  readonly #limit: number;
  #parts: Buffer[] = [];
  #size = 0;

  constructor(limit = MAX_MESSAGE_BYTES) { this.#limit = limit; }

  /** Throws a `RangeError` as soon as a line is too long, without waiting for its end. */
  *push(chunk: Buffer): Generator<Buffer> {
    let from = 0;
    for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, from)) {
      this.#take(chunk.subarray(from, at));
      yield Buffer.concat(this.#parts);
      this.#parts = [];
      this.#size = 0;
      from = at + 1;
    }
    this.#take(chunk.subarray(from));
  }

  #take(part: Buffer): void {
    this.#size += part.length;
    if (this.#size > this.#limit) throw new RangeError(`a message is longer than ${this.#limit} bytes`);
    if (part.length > 0) this.#parts.push(part);
  }
}

export type Reply = { ok: true; result: unknown } | { ok: false; reason: "crashed" | "invalid_output" | "timeout" } | { ok: false; reason: "error"; code: number; message: string };

/** One connection to one process. After any failure except `error` it is closed for good. */
export class Connection {
  readonly #input: Writable;
  #open: { id: number; settle: (reply: Reply) => void } | undefined;
  #lastId = 0;
  #closed: Reply | undefined;

  constructor(child: ChildProcess, limit = MAX_MESSAGE_BYTES) {
    this.#input = child.stdin!;
    const reader = new LineReader(limit);
    (child.stdout as Readable).on("data", (chunk: Buffer) => {
      if (this.#closed) return;
      try {
        for (const line of reader.push(chunk)) this.#receive(line);
      } catch {
        this.close({ ok: false, reason: "invalid_output" });
      }
    });
    child.stdout!.on("error", () => this.close({ ok: false, reason: "crashed" }));
    this.#input.on("error", () => this.close({ ok: false, reason: "crashed" }));
    child.on("error", () => this.close({ ok: false, reason: "crashed" }));
    // `close` comes after the last output, so an answer sent just before the end still counts.
    child.on("close", () => this.close({ ok: false, reason: "crashed" }));
  }

  get closed(): boolean { return this.#closed !== undefined; }

  async request(method: string, params: Record<string, unknown>, deadlineMs: number): Promise<Reply> {
    if (this.#closed) return this.#closed;
    if (this.#open) throw new Error("a worker answers one request at a time");
    const id = ++this.#lastId;
    let timer: NodeJS.Timeout | undefined;
    const reply = await new Promise<Reply>((settle) => {
      this.#open = { id, settle };
      timer = setTimeout(() => {
        // A busy event loop delivers the timer before an answer that is already here; look once more.
        setImmediate(() => { if (this.#open?.id === id) this.close({ ok: false, reason: "timeout" }); });
      }, deadlineMs);
      this.#input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
    clearTimeout(timer);
    return reply;
  }

  close(why: Reply): void {
    this.#closed ??= why;
    const open = this.#open;
    this.#open = undefined;
    open?.settle(why);
  }

  #receive(line: Buffer): void {
    const message = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line)) as Record<string, unknown> | null;
    const open = this.#open;
    const known = message !== null && typeof message === "object" && !Array.isArray(message) && message["jsonrpc"] === "2.0";
    if (!known || !open || message["id"] !== open.id || ("result" in message) === ("error" in message)) throw new SyntaxError("not the answer to the open request");
    const error = message["error"] as { code?: unknown; message?: unknown } | undefined;
    if (error !== undefined && !(Number.isInteger(error?.code) && typeof error.message === "string")) throw new SyntaxError("not an error object");
    this.#open = undefined;
    open.settle(error ? { ok: false, reason: "error", code: error.code as number, message: error.message as string } : { ok: true, result: message["result"] });
  }
}
