// SPDX-License-Identifier: AGPL-3.0-only

// The server process with modules and steps of a scenario. Like src/main.ts it has no top-level await. Arguments:
// project folder, scenario, and what the scenario wants to know.

import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { recoverSessions } from "@keraia/host";
import type { ServerOptions } from "../../src/app.ts";
import { LIMITS } from "../../src/limits.ts";
import type { CreateModule } from "../../src/ports/index.ts";
import { run } from "../../src/run.ts";
import { systemSeams } from "../../src/seams.ts";
import { modules } from "./modules.ts";

const [folder, scenario, detail = ""] = process.argv.slice(2) as [string, string, string?];
const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
const at = (wanted: string, action: () => Promise<void>) => ({ pass() {}, reach: (step: string) => (step === wanted ? action() : Promise.resolve()) });
const fatal = async () => {
  setTimeout(() => { throw new Error("canary-7f3a"); }, 0);
  await sleep(200);
};

/** A job that does not hear its signal, and a program that only a signal ends. */
const deaf: CreateModule = ({ jobs, life }) => {
  jobs.start({ kind: "build", equal: "a", run: () => new Promise(() => {}) });
  const program = spawn("/bin/sh", ["-c", "sleep 60 & wait"], { detached: true, stdio: "ignore" });
  life.onLeaving("processes", () => { process.kill(-program.pid!, "SIGKILL"); });
  writeFileSync(join(folder, "pid"), String(program.pid));
  return {};
};

let left = Number(detail.split("@")[1] ?? 0);
/** Somebody stops the server at this step. Its handler comes when the process is free again. */
let isStopped = false;
const stopAt = (step: string): boolean => step === detail && !isStopped && (isStopped = process.kill(process.pid, "SIGTERM"));
const killAt = (step: string): void => { if (step === detail.split("@")[0] && left-- === 0) process.kill(process.pid, "SIGKILL"); };

const SCENARIOS: Record<string, Partial<ServerOptions>> = {
  deaf: { parts: { modules: { ...modules, build: deaf } }, limits: { ...LIMITS, ...(detail !== "" && { stopMs: Number(detail) }) } },
  /** Waits in the middle of the start until somebody stops the server. */
  "slow start": {
    seams: { ...systemSeams(), steps: at("start.recover", () => new Promise((resolve) => {
      process.once("SIGTERM", () => setTimeout(() => {
        // The start goes on and may still write, so nothing can have been given back yet.
        writeFileSync(join(folder, "locked"), String(existsSync(join(folder, ".keraia/ledger/ledger.lock"))));
        resolve();
      }, 100));
      writeFileSync(join(folder, "waiting"), "");
    })) },
  },
  stopped: { seams: { ...systemSeams(), steps: { pass: stopAt, reach: async (step) => { if (stopAt(step)) await sleep(50); } } } },
  "fatal in a command": { seams: { ...systemSeams(), steps: at("command.validated", fatal) } },
  "fatal in the start": { seams: { ...systemSeams(), steps: at("start.recover", fatal) } },
  "quick heartbeat": { limits: { ...LIMITS, published: { ...LIMITS.published, heartbeatMs: Number(detail) } } },
  recovery: {
    // The calls are closed by MODEL, which is in every server.
    parts: { modules: { ...modules, sessions: () => ({ recovery: [recoverSessions(-1)] }) } },
    seams: { ...systemSeams(), steps: { pass: killAt, reach: async (step) => killAt(step) } },
  },
};

void run([folder], { version: "0.0.0-test", seams: systemSeams(), ...SCENARIOS[scenario]! });
