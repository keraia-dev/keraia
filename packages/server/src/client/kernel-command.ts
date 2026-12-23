// SPDX-License-Identifier: AGPL-3.0-only

// Who carries out a command of `keraia-kernel` that writes: the server of the project if one runs, otherwise the command
// itself (CLIENT-10). The lock decides, never the socket: a server that stops takes its socket away while its last
// commands still run, and one that is blocked refuses connections.

import { randomUUID } from "node:crypto";
import type { LockOwner, LockState } from "@keraia/kernel/core";
import type { CommandOperation } from "../contract/index.ts";
import { LIMITS } from "../limits.ts";
import { Client, type ClientOptions, systemClock } from "./client.ts";
import { ClientError, type Problem } from "./problem.ts";
import type { Outcome } from "./sending.ts";

/** How often the lock is looked at. */
const LOOK_MS = 100;
const GOING: ReadonlySet<string> = new Set(["stopped", "restart_timeout"]);

export interface KernelCommand<Result, Ledger extends { close(): void }> {
  /** Used for the key in the ledger, whoever writes it, so the command counts once. */
  readonly key?: string;
  /** What the lock of the ledger says now: `lockOf` of the kernel, with the same host as the servers. */
  readonly lock: () => LockState;
  /** How a server calls itself in the lock. */
  readonly serverProgram: string;
  /** Sends it to the server, with this key, and waits for the job if there is one. Not for approvals: it may be sent to a second server. */
  readonly send: (client: Client, key: string) => Promise<Result>;
  /** Opens the ledger, which takes the lock. */
  readonly open: () => Ledger;
  /** What the command has done if the ledger has it already: a server may have died between its commit and its answer. */
  readonly find: (ledger: Ledger, key: string) => Result | undefined;
  /** Does it here, with this key. */
  readonly write: (ledger: Ledger, key: string) => Result | Promise<Result>;
}

/**
 * Fails with a `ClientError`, and then nothing was written unless its `details` have `mayBeRecorded`. A `LedgerError` of
 * the kernel comes through as it is.
 */
export async function runKernelCommand<Result, Ledger extends { close(): void }>(command: KernelCommand<Result, Ledger>, options: Omit<ClientOptions, "launch" | "after">): Promise<Result> {
  const { key = randomUUID(), lock, serverProgram } = command;
  const clock = options.clock ?? systemClock;
  const stallMs = options.limits?.startStallMs ?? LIMITS.startStallMs;
  const pause = () => new Promise<void>((resolve) => { clock.after(LOOK_MS, resolve); });
  let mayBeRecorded = false;
  const refuse = (problem: Problem): ClientError => new ClientError(mayBeRecorded ? { ...problem, details: { ...problem.details, mayBeRecorded } } : problem);

  for (let since = clock.monotonic(); ; await pause()) {
    const { state, owner } = lock();
    if (state !== "held") {
      // The kernel takes the lock of a process that has died, and refuses with its reasons one it cannot judge.
      const made = await alone(command, key);
      if (made) return made.result;
      continue;
    }
    if (!owner) {
      if (clock.monotonic() - since > stallMs) throw refuse({ code: "locked", message: "Another process is taking the lock of this ledger." });
      continue;
    }
    const { pid, program } = owner;
    if (program !== serverProgram) throw refuse({ code: "locked", message: `The ledger is in use by process ${pid}, ${program}.`, details: { pid, command: program } });
    const asked = await throughServer(command, key, owner, { ...options, clock }, stallMs);
    if ("result" in asked) return asked.result;
    mayBeRecorded ||= asked.mayBeRecorded;
    if (asked.problem) throw refuse(asked.problem);
    since = clock.monotonic();
  }
}

/** `undefined`: somebody else has taken the lock. */
async function alone<Result, Ledger extends { close(): void }>({ open, find, write }: KernelCommand<Result, Ledger>, key: string): Promise<{ result: Result } | undefined> {
  let ledger: Ledger;
  try {
    ledger = open();
  } catch (error) {
    if ((error as { code?: unknown }).code === "locked") return undefined;
    throw error;
  }
  try {
    return { result: find(ledger, key) ?? await write(ledger, key) };
  } finally {
    ledger.close();
  }
}

type Asked<Result> = { result: Result } | { problem?: Problem; mayBeRecorded: boolean };

/** Waits as long as the server makes progress. Without a problem and a result it has gone, and the lock says who is next. */
async function throughServer<Result, Ledger extends { close(): void }>({ lock, send }: KernelCommand<Result, Ledger>, key: string, owner: LockOwner, options: ClientOptions & { readonly clock: NonNullable<ClientOptions["clock"]> }, stallMs: number): Promise<Asked<Result>> {
  const { clock } = options;
  const client = new Client(options);
  let isAnswered = false;
  let sent: Promise<{ result: Result } | { error: unknown }> | undefined;
  let problem: Problem | undefined;
  client.start();
  let done: number | undefined;
  for (let since = clock.monotonic(); !isAnswered; await new Promise<void>((resolve) => { clock.after(LOOK_MS, resolve); })) {
    // The lock of a process that has died stays, and is `stale`.
    const now = lock();
    if (now.state !== "held" || now.owner?.token !== owner.token) break;
    // A server that has said good-bye may still be writing. It has gone when its lock has.
    if (client.phase === "failed" && !GOING.has(client.problem!.code)) {
      ({ problem } = client);
      break;
    }
    if (client.phase === "live") sent ??= send(client, key).then((result) => ({ result }), (error: unknown) => ({ error })).finally(() => { isAnswered = true; });
    const { phase, progress = { done } } = client;
    if (phase === "live" || progress.done !== done) [done, since] = [progress.done, clock.monotonic()];
    if (clock.monotonic() - since <= stallMs) continue;
    problem = { code: "server_unresponsive", message: "The server of this project runs, but it does not answer.", details: { pid: owner.pid } };
    break;
  }
  client.close();
  const answer = await sent;
  if (!answer) return { ...(problem && { problem }), mayBeRecorded: false };
  if ("result" in answer) return answer;
  const { error } = answer;
  if (!(error instanceof ClientError)) throw error;
  // Not what the server has said, but what is left when nobody can be asked any more.
  return error.code === "closed" ? { ...(problem && { problem }), mayBeRecorded: true } : { problem: error.problem, mayBeRecorded: false };
}

/** What a command has answered, or an error that says why it does not count. */
export function done<Op extends CommandOperation>(outcome: Outcome<Op>): Extract<Outcome<Op>, { state: "done" }> {
  if (outcome.state === "done") return outcome as Extract<Outcome<Op>, { state: "done" }>;
  if (outcome.state === "unclear") throw new ClientError({ code: "closed", message: "The command may have been recorded." });
  throw new ClientError(outcome.error ?? { code: "not_recorded", message: "The command was lost on its way and was not recorded." });
}
