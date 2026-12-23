// SPDX-License-Identifier: AGPL-3.0-only

// macOS: the client of `keraia_workers.guard`, which finds the processes of a sandbox by a tag they
// cannot take off, and ends them when this process is gone. guard.py explains how.

import { spawn } from "node:child_process";
import { constants } from "node:os";
import { type Python, workerCommand } from "./python.ts";
import { Connection } from "./rpc.ts";

const DEADLINE_MS = 30_000;

export class Guard {
  readonly #python: Python;
  readonly #open = new Map<string, number>();
  #connection: Connection | undefined;
  #stop = () => {};
  #queue: Promise<unknown> = Promise.resolve();

  constructor(python: Python) { this.#python = python; }

  /** From now on the processes with this tag end with this process, or when their memory exceeds the limit. */
  async open(tag: string, memoryBytes: number): Promise<void> {
    this.#open.set(tag, memoryBytes);
    await this.#request("guard.open", { tag, memory_bytes: memoryBytes });
  }

  async signal(tag: string, signal: NodeJS.Signals | 0): Promise<number> {
    return (await this.#request("guard.signal", { tag, signal: signal && constants.signals[signal] }) as { count: number }).count;
  }

  /** Kills what is left and returns when nothing is. Works for the tag of an earlier process of ours as well. */
  async close(tag: string): Promise<{ left: number; memoryExceeded: boolean }> {
    const { left, memory_exceeded } = await this.#request("guard.close", { tag }) as { left: number; memory_exceeded: boolean };
    this.#open.delete(tag);
    return { left, memoryExceeded: memory_exceeded };
  }

  stop(): void { this.#stop(); }

  #request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const answer = this.#queue.then(async () => {
      // A second try with a new process: nothing here depends on what the first one knew.
      for (let attempt = 0; ; attempt++) {
        const connection = this.#connection && !this.#connection.closed ? this.#connection : await this.#start();
        const reply = await connection.request(method, params, DEADLINE_MS);
        if (reply.ok) return reply.result;
        this.#stop();
        if (attempt === 1) throw new Error(`the process guard failed: ${reply.reason === "error" ? reply.message : reply.reason}`);
      }
    });
    this.#queue = answer.catch(() => {});
    return answer;
  }

  async #start(): Promise<Connection> {
    const [file, ...args] = workerCommand(this.#python, "keraia_workers.guard");
    // Its own session: a Ctrl-C in the terminal must not reach it before it has done its work.
    const child = spawn(file!, args, { stdio: ["pipe", "pipe", "ignore"], env: {}, cwd: "/", detached: true });
    const connection = new Connection(child);
    this.#connection = connection;
    let expected = false;
    this.#stop = () => { expected = true; connection.close({ ok: false, reason: "crashed" }); child.stdin.end(); };
    // Lost while programs run: a new one has to watch them, or nothing limits their memory and nothing ends them after us.
    // One that does not even last a second is left to the next request, which reports it.
    const started = performance.now();
    child.once("exit", () => { if (!expected && this.#open.size > 0 && performance.now() - started > 1_000) void this.#request("hello", {}).catch(() => {}); });
    child.unref();
    for (const pipe of [child.stdin, child.stdout]) (pipe as unknown as { unref?: () => void }).unref?.();
    for (const [tag, memory_bytes] of this.#open) await connection.request("guard.open", { tag, memory_bytes }, DEADLINE_MS);
    return connection;
  }
}
