// SPDX-License-Identifier: AGPL-3.0-only

// AUDIT. The small model that judges support on this machine. It is started when it is needed first, because loading its
// weights takes a minute and gigabytes, and most projects name another checker. Whatever keeps it from working is an answer
// with a reason and never an exception: a check without a verdict is `inconclusive`, and is asked for again.

import { join } from "node:path";
import { LocalChecker, findPython } from "@keraia/workers";
import type { CheckerPort, Clock, Core } from "../ports/index.ts";
import { Confined, type Look, createLook } from "./sandbox.ts";

export interface RunningChecker extends CheckerPort { close(): Promise<void> }
/** Starts the model, or says that there is none. */
export type StartChecker = () => Promise<RunningChecker | undefined>;

/** The only one whose files are pinned (`keraia_workers.models`). */
const MODEL = "factcg-deberta-v3-large";
/** So long nobody looks again for a model that was not there. */
const REST_MS = 60_000;

const MISSING = { ok: false, reason: "worker_unavailable", detail: "there is no local checker: KERAIA_CHECKER_MODEL has to name the folder with its weights" } as const;

export function createChecker({ site, clock, life, log }: Pick<Core, "site" | "clock" | "life" | "log">, start: StartChecker = localChecker(site.root, createLook({ clock, life, log }))): CheckerPort {
  const worker = new Worker(clock, start);
  life.onLeaving("processes", () => worker.close());
  return {
    identity: async () => (await worker.get())?.identity() ?? MISSING,
    score: async (items, deadlineMs) => (await worker.get())?.score(items, deadlineMs) ?? MISSING,
  };
}

class Worker {
  readonly #clock: Pick<Clock, "monotonic">;
  readonly #start: StartChecker;
  #running: Promise<RunningChecker | undefined> | undefined;
  #missingSince: number | undefined;
  #closed = false;

  constructor(clock: Pick<Clock, "monotonic">, start: StartChecker) {
    this.#clock = clock;
    this.#start = start;
  }

  async get(): Promise<RunningChecker | undefined> {
    if (this.#closed || (this.#missingSince !== undefined && this.#clock.monotonic() - this.#missingSince < REST_MS)) return undefined;
    this.#missingSince = undefined;
    const running = await (this.#running ??= this.#start().catch(() => undefined));
    if (!running) {
      this.#running = undefined;
      this.#missingSince ??= this.#clock.monotonic();
    }
    return running;
  }

  async close(): Promise<void> {
    this.#closed = true;
    await (await this.#running)?.close();
  }
}

const variable = (name: string): string | undefined => process.env[name] || undefined;

/** Like the other workers it runs without a sandbox where there is none: its texts come in messages, and without a sandbox there is no release anyway. */
export const localChecker = (project: string, look: Look): StartChecker => async () => {
  const dir = variable("KERAIA_CHECKER_MODEL");
  if (dir === undefined) return undefined;
  const python = await findPython(variable("KERAIA_CHECKER_PYTHON") ?? variable("KERAIA_PYTHON") ?? join(import.meta.dirname, "../../../../py/.venv/bin/python"));
  const workers = new Confined(look, (sandbox) => new LocalChecker({ project, python, sandbox, model: MODEL, dir }));
  return {
    identity: () => workers.use((checker) => checker.identity()), score: (items, deadlineMs) => workers.use((checker) => checker.score(items, deadlineMs)),
    close: () => workers.close(),
  };
};
