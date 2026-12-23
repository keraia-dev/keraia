// SPDX-License-Identifier: AGPL-3.0-only

// Long-lived worker processes. A process that breaks the protocol, dies or overstays its deadline
// is killed with everything it started, and the next request gets a fresh one.

import { setTimeout as sleep } from "node:timers/promises";
import type { ExtractionFailure } from "@keraia/schema";
import { newUlid, systemRuntime } from "@keraia/kernel/core";
import { Connection, MAX_MESSAGE_BYTES, type Reply } from "./rpc.ts";
import { type Program, type Running, type Sandbox, startUnconfined } from "./sandbox.ts";

export const PROTOCOL = 1;

export interface PoolOptions {
  /** `null` runs the workers unprotected. The session must then say `sandbox: none`, and nothing can be released. */
  sandbox: Sandbox | null;
  program: Omit<Program, "tag" | "stdin">;
  /** What `hello` has to offer. A worker of another protocol or version is not used. */
  version: string;
  methods: readonly string[];
  size?: number;
  handshakeMs?: number;
  /** How much later than the worker itself we stop waiting for it. */
  graceMs?: number;
  maxWaiting?: number;
  maxMessageBytes?: number;
  /** Pauses between failed starts; after the last one the pool is down for `downMs`. */
  retryMs?: readonly number[];
  downMs?: number;
}

export type Outcome = { ok: true; result: unknown } | { ok: false; reason: ExtractionFailure; detail: string };

export interface Hello { protocol: number; worker: string; version: string; methods: string[]; models: Record<string, string>[] }

interface Worker { connection: Connection; running: Running; hello: Hello; log: () => string }

/** Error codes of keraia_workers.rpc. Any other error is the worker's own fault. */
const ERRORS: Record<number, ExtractionFailure> = { [-32001]: "unsupported", [-32002]: "timeout", [-32003]: "crashed", [-32004]: "out_of_memory", [-32005]: "too_large" };
const LOG_BYTES = 64 * 1024;

export class WorkerPool {
  readonly #options: Required<PoolOptions>;
  readonly #idle: Worker[] = [];
  readonly #busy = new Set<Worker>();
  /** Processes that have not said hello yet, and starts that have not ended. */
  readonly #unready = new Set<Running>();
  readonly #starting = new Set<Promise<Worker>>();
  readonly #waiting: (() => void)[] = [];
  #slots: number;
  #downUntil = 0;
  #closed = false;

  constructor(options: PoolOptions) {
    this.#options = { size: 1, handshakeMs: 30_000, graceMs: 2_000, maxWaiting: 256, maxMessageBytes: MAX_MESSAGE_BYTES, retryMs: [200, 800], downMs: 60_000, ...options };
    this.#slots = this.#options.size;
  }

  /** The deadline is for the work and starts when a worker takes it: a request nobody has seen does not time out. */
  async request(method: string, params: Record<string, unknown>, deadlineMs: number): Promise<Outcome> {
    if (this.#slots === 0 && this.#waiting.length >= this.#options.maxWaiting) return unavailable("too many requests are waiting");
    return await this.#inSlot(async () => {
      const worker = await this.#take();
      if (typeof worker === "string") return unavailable(worker);
      const reply = await worker.connection.request(method, { ...params, deadline_ms: deadlineMs }, deadlineMs + this.#options.graceMs);
      return await this.#finish(worker, reply);
    });
  }

  /** Says what the workers are. Starts one only if there is none. */
  async hello(): Promise<Hello | string> {
    const known = [...this.#idle, ...this.#busy].find(({ connection }) => !connection.closed);
    if (known) return known.hello;
    return await this.#inSlot(async () => {
      const worker = await this.#take();
      if (typeof worker === "string") return worker;
      this.#busy.delete(worker);
      if (!this.#closed) this.#idle.push(worker);
      return worker.hello;
    });
  }

  /** Kills the workers and returns when they are gone; requests that are open or waiting end as `crashed` or `worker_unavailable`. */
  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([...[...this.#idle.splice(0), ...this.#busy].map(({ running }) => running), ...this.#unready].map((running) => running.end()));
    await Promise.allSettled(this.#starting);
  }

  async #inSlot<T>(use: () => Promise<T>): Promise<T> {
    if (this.#slots > 0) this.#slots--;
    else await new Promise<void>((resolve) => this.#waiting.push(resolve));
    try {
      return await use();
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#slots++;
    }
  }

  async #finish(worker: Worker, reply: Reply): Promise<Outcome> {
    if (reply.ok || reply.reason === "error") {
      this.#busy.delete(worker);
      if (this.#closed) await worker.running.end();
      else this.#idle.push(worker);
      if (reply.ok) return reply;
      return { ok: false, reason: ERRORS[reply.code] ?? "crashed", detail: reply.message };
    }
    const { memoryExceeded } = await worker.running.end();
    this.#busy.delete(worker);
    return memoryExceeded ? { ok: false, reason: "out_of_memory", detail: "the worker used too much memory" } : { ok: false, reason: reply.reason, detail: worker.log() };
  }

  /** An idle worker or a new one, now busy, or the reason why there is none. From the check of `#closed` to the entry in `#busy` nothing waits, so `close` misses no worker. */
  async #take(): Promise<Worker | string> {
    for (let worker = this.#idle.pop(); worker; worker = this.#idle.pop()) {
      if (!worker.connection.closed) {
        this.#busy.add(worker);
        return worker;
      }
      await worker.running.end();
    }
    if (Date.now() < this.#downUntil) return "workers do not start";
    let problem = "";
    for (const pause of [0, ...this.#options.retryMs]) {
      if (pause > 0) await sleep(pause);
      if (this.#closed) return "the pool is closed";
      const start = this.#start();
      this.#starting.add(start);
      try {
        const worker = await start;
        if (!this.#closed) {
          this.#busy.add(worker);
          return worker;
        }
        await worker.running.end();
      } catch (error) {
        problem = (error as Error).message;
      } finally {
        this.#starting.delete(start);
      }
    }
    if (this.#closed) return "the pool is closed";
    this.#downUntil = Date.now() + this.#options.downMs;
    return `workers do not start: ${problem}`;
  }

  async #start(): Promise<Worker> {
    const { sandbox, version, methods, handshakeMs, maxMessageBytes } = this.#options;
    const program: Program = { ...this.#options.program, stdin: "pipe", tag: newUlid(systemRuntime) };
    const running = sandbox ? await sandbox.start(program) : startUnconfined(program);
    this.#unready.add(running);
    try {
      const log = keepTail(running.child.stderr!);
      const connection = new Connection(running.child, maxMessageBytes);
      const reply: Reply = this.#closed ? { ok: false, reason: "crashed" } : await connection.request("hello", { protocol: PROTOCOL }, handshakeMs);
      const hello = reply.ok ? (reply.result as Partial<Hello> | null) : null;
      if (hello?.protocol === PROTOCOL && hello.version === version && Array.isArray(hello.methods) && methods.every((method) => hello.methods!.includes(method))) {
        return { connection, running, hello: { worker: "", models: [], ...hello } as Hello, log };
      }
      await running.end();
      throw new Error(reply.ok ? `the worker offers ${JSON.stringify(reply.result).slice(0, 300)}` : `${reply.reason}: ${log() || "no output"}`);
    } finally {
      this.#unready.delete(running);
    }
  }
}

const unavailable = (detail: string): Outcome => ({ ok: false, reason: "worker_unavailable", detail });

/** Always read, or a worker that writes a lot would block; only the end is kept. */
function keepTail(stream: NodeJS.ReadableStream): () => string {
  let tail: Buffer = Buffer.alloc(0);
  stream.on("data", (chunk: Buffer) => { tail = Buffer.concat([tail, chunk]).subarray(-LOG_BYTES); });
  stream.on("error", () => {});
  return () => tail.toString("utf8").trim();
}
