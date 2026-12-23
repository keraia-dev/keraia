// SPDX-License-Identifier: AGPL-3.0-only

// What runs in a server while it stops, in place of RUN, WORK and AUDIT: a call to a model, a command of the shell and a
// job. Each ends the way the ports ask of its module. LIFE decides when.

import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { after } from "node:test";
import { KERNEL_ACTOR, newUlid } from "@keraia/kernel/core";
import type { LedgerEvent } from "@keraia/schema";
import type { Parts } from "../../src/app.ts";
import { createOutside } from "../../src/outside/index.ts";
import type { CommandHandler, Core, CreateModule, Leaving } from "../../src/ports/index.ts";
import { scriptedModels } from "../support/models.ts";
import { startProcess } from "../support/process.ts";
import { within } from "../support/wait.ts";
import { aborted, modules, requested, started } from "./modules.ts";

/** For tests with real processes. Bun allows 5 s, and a server looks around only every 5 s. A test that goes on after its time is over spoils the next one. */
export const PATIENT = { timeout: 60_000 };

export const typesOf = (events: readonly LedgerEvent[]): string[] => events.map(({ type }) => type);
export const recoveriesOf = (events: readonly LedgerEvent[]): number => typesOf(events).filter((type) => type === "ledger.lock_recovered").length;
export const hasLock = (root: string): boolean => existsSync(join(root, ".keraia/ledger/ledger.lock"));
export const inodeOf = (path: string): number => statSync(path).ino;

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Real time, for what happens outside this process. */
export async function eventually(what: string, holds: () => boolean | Promise<boolean>): Promise<void> {
  let over = false;
  await within((async () => { while (!over && !(await holds())) await new Promise((resolve) => { setTimeout(resolve, 5); }); })(), () => `not in time: ${what}`).finally(() => { over = true; });
}

/** The shipped entry point with ./faults.ts loaded before it. */
export const withFaults = (root: string) => startProcess(root, undefined, ([bun, ...rest]) => [bun!, "--preload", join(import.meta.dirname, "faults.ts"), ...rest]);
/** The server of ./child.ts in one of its scenarios. */
export const inScenario = (root: string, scenario: string, detail = "") => startProcess(root, undefined, ([bun]) => [bun!, join(import.meta.dirname, "child.ts"), root, scenario, detail]);

/** While stopping, the end of the work is recorded; after a failed write nobody tries. */
const canRecord = (why: Leaving): boolean => why === "stopping" || why === "restarting";

/** A model that streams, a program that runs and an audit, each until the server ends it. */
export function ongoingWork() {
  let core: Core;
  /** Who has ended, in this order. */
  const ended: string[] = [];
  const models = scriptedModels({ generator: [{ steps: [{ text: "Dense" }, "hang"] }] });
  const aborting = new AbortController();
  let model: Promise<void> = Promise.resolve();
  let program = { pid: 0, over: Promise.resolve() };
  let session = "";
  let call = "";

  const abortTurn: CommandHandler<"abortTurn"> = {
    evenReadOnly: true,
    decide: (_tx, { params }) => {
      aborting.abort();
      return { changed: !ended.includes("model"), body: { session: params.session, state: "idle" } as never };
    },
    answer: () => { throw new Error("nothing was recorded"); },
  };

  const sessions: CreateModule = (given) => {
    core = given;
    core.life.onLeaving("sessions", async (why) => {
      aborting.abort();
      await model;
      ended.push("model");
      if (canRecord(why)) await core.journal.record((tx) => tx.append(aborted(session, call), { type: "session.paused", session, actor: KERNEL_ACTOR, data: { reason: "restart" } }));
    });
    return { routes: { abortTurn: { command: abortTurn } } };
  };
  const workspace: CreateModule = ({ life }) => {
    life.onLeaving("processes", async () => {
      if (program.pid > 0) process.kill(-program.pid, "SIGTERM");
      await program.over;
      ended.push("program");
    });
    return {};
  };

  return {
    parts: { modules: { ...modules, sessions, workspace }, outside: (around) => ({ ...createOutside(around), models }) } satisfies Partial<Parts>,
    ended,
    get core() { return core; },
    get session() { return session; },
    get pid() { return program.pid; },
    requests: () => models.requests("generator").length,
    /** Resolves when all three are running. */
    async begin(): Promise<void> {
      [session, call] = [newUlid({ now: () => core.clock.now(), random: core.random }), newUlid({ now: () => core.clock.now(), random: core.random })];
      await core.journal.record((tx) => tx.append(started(tx, session), requested(session, call)));
      const streaming = Promise.withResolvers<void>();
      model = (async () => {
        const request = { system: "s", messages: [{ role: "user" as const, text: "q" }] };
        for await (const event of core.models.open("generator").stream(request, aborting.signal)) if (event.type === "text_delta") streaming.resolve();
      })().catch(() => {});

      const child = spawn("/bin/sh", ["-c", "sleep 60 & wait"], { detached: true, stdio: "ignore" });
      after(() => { child.kill("SIGKILL"); });
      program = { pid: child.pid!, over: new Promise((resolve) => { child.once("exit", () => resolve()); }) };

      const auditing = Promise.withResolvers<void>();
      core.jobs.start({
        kind: "audit", equal: "a",
        run: (job) => new Promise((_, reject) => {
          job.signal.addEventListener("abort", () => { ended.push("audit"); reject(new Error("aborted")); });
          auditing.resolve();
        }),
      });
      await within(Promise.all([streaming.promise, auditing.promise]), () => "the work did not begin");
    },
  };
}
