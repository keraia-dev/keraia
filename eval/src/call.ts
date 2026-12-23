// SPDX-License-Identifier: AGPL-3.0-only

import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

/** How long a program may take to end after it was asked to. */
const GRACE_MS = 5_000;

export interface Call { readonly argv: readonly string[]; readonly cwd: string; readonly env: Readonly<Record<string, string>>; /** File for all that it writes. */ readonly output: string; readonly limitMs: number }

/**
 * Runs a program and gives its exit code, the signal that ended it, or why it did not start. What it has started itself
 * ends with it, whether it ended or ran out of time: otherwise it would go on asking the registries during the next call.
 * It writes to a file and not to a pipe, because a pipe stays open as long as any of its children lives.
 */
export async function call({ argv: [program, ...args], cwd, env, output, limitMs }: Call, graceMs = GRACE_MS): Promise<number | string> {
  const file = openSync(output, "w");
  // A group of its own, with the PID of the program as its number.
  const child = spawn(program!, args, { cwd, env, stdio: ["ignore", file, file], detached: true });
  closeSync(file);
  const exited = new Promise<number | string>((resolve) => { child.once("error", (error) => resolve(error.message)).once("exit", (status, signal) => resolve(status ?? signal ?? "?")); });
  const { pid } = child;
  if (pid === undefined) return await exited;
  // It does not hear the Ctrl-C of the terminal any more.
  const interrupted = (signal: NodeJS.Signals): void => { signalGroup(pid, "SIGKILL"); process.exit(signal === "SIGINT" ? 130 : 143); };
  process.once("SIGINT", interrupted).once("SIGTERM", interrupted);
  const limit = setTimeout(() => signalGroup(pid, "SIGTERM"), limitMs);
  const last = setTimeout(() => signalGroup(pid, "SIGKILL"), limitMs + graceMs);
  try {
    return await exited;
  } finally {
    clearTimeout(limit);
    clearTimeout(last);
    if (signalGroup(pid, "SIGTERM")) {
      for (const until = Date.now() + graceMs; Date.now() < until && signalGroup(pid, 0);) await delay(20);
      signalGroup(pid, "SIGKILL");
    }
    process.off("SIGINT", interrupted).off("SIGTERM", interrupted);
  }
}

/** Whether anybody of the group was still there. */
function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(-pid, signal);
  } catch {
    return false;
  }
}
