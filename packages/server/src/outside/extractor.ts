// SPDX-License-Identifier: AGPL-3.0-only

// SRC. Who may use the workers that take text out of files, and when. Two run at a time. A session comes before an import,
// but an import that has waited half a minute gets its turn (SRC-06, SRC-08). A file that was being read at two crashes of
// the server is not read a third time (LIFE-05).

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SourceExtractor } from "@keraia/host/sources";
import { type ExtractionOutcome, type TextExtractor, hashJson, sha256 } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import type { Extractor } from "@keraia/schema";
import { WorkerExtractor } from "@keraia/workers";
import type { Clock, Core } from "../ports/index.ts";
import { Confined, type Look, createLook } from "./sandbox.ts";

export interface Workers extends TextExtractor { close(): Promise<void>; isSandboxed?(): Promise<boolean> }
/** Starts what the workers need, or says that there is nothing to start. */
export type StartWorkers = () => Promise<{ version: string; workers: Workers } | undefined>;

export const RUNNING = 2;
const WAITING = 256;
/** After this time without a turn for the background a job of it goes first. */
const PATIENCE_MS = 30_000;
/** So long nobody looks again for a Python that was not there. */
const REST_MS = 60_000;
const FILE_BYTES = 50 * 1024 * 1024;
const CRASHES = 2;

interface Waiting { readonly since: number; readonly background: boolean; go(): void }

/** Slots for two classes of work. */
export class Turns {
  readonly #clock: Pick<Clock, "monotonic">;
  #free: number;
  #waiting: Waiting[] = [];
  /** When a background job last got a turn. */
  #last = -Infinity;

  constructor(clock: Pick<Clock, "monotonic">, slots = RUNNING) {
    this.#clock = clock;
    this.#free = slots;
  }

  /** Resolves when it is this one's turn, to a function that ends it. `undefined`: too many wait already, and only a session may join them. */
  async take(background: boolean, signal?: AbortSignal): Promise<(() => void) | undefined> {
    signal?.throwIfAborted();
    if (this.#free === 0) {
      if (background && this.#waiting.length >= WAITING) return undefined;
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const waiting: Waiting = { since: this.#clock.monotonic(), background, go: resolve };
      this.#waiting.push(waiting);
      const abort = () => {
        if (!this.#waiting.includes(waiting)) return;
        this.#waiting = this.#waiting.filter((other) => other !== waiting);
        reject(signal!.reason as Error);
      };
      signal?.addEventListener("abort", abort, { once: true });
      await promise.finally(() => { signal?.removeEventListener("abort", abort); });
    } else {
      this.#free--;
      if (background) this.#last = this.#clock.monotonic();
    }
    let isOver = false;
    return () => {
      if (isOver) return;
      isOver = true;
      const next = this.#next();
      if (next) next.go();
      else this.#free++;
    };
  }

  #next(): Waiting | undefined {
    const now = this.#clock.monotonic();
    const background = this.#waiting.find((one) => one.background);
    // One of them each half a minute: many that have waited long must not hold up a session in their turn.
    const isDue = background && now - Math.max(background.since, this.#last) >= PATIENCE_MS;
    const next = isDue ? background : this.#waiting.find((one) => !one.background) ?? background;
    this.#waiting = this.#waiting.filter((other) => other !== next);
    if (next?.background) this.#last = now;
    return next;
  }
}

export type ExtractorSurroundings = Pick<Core, "site" | "clock" | "life" | "log">;

export function createExtractor({ site, clock, life, log }: ExtractorSurroundings, start: StartWorkers = pythonWorkers(site.root, createLook({ clock, life, log }))): SourceExtractor {
  const turns = new Turns(clock);
  const marks = join(projectPaths(site.root).index, "extracting");
  const leaving = new AbortController();
  let started: { at: number; workers: ReturnType<StartWorkers> } | undefined;
  const tell = (canRead: boolean): void => { life.warn("worker_unavailable", !canRead); };
  /** Two callers at once get the same start. */
  const running = async (): ReturnType<StartWorkers> => {
    for (;;) {
      const last = started;
      const found = await last?.workers;
      if (last && (found || clock.monotonic() - last.at < REST_MS)) return found;
      if (started !== last) continue;
      // Whatever keeps them from starting, there are none for now, and reading goes on without a text. The rest begins when that is known.
      const next: NonNullable<typeof started> = { at: 0, workers: start().catch(() => undefined).then((found) => { next.at = clock.monotonic(); tell(found !== undefined); return found; }) };
      started = next;
    }
  };
  life.onLeaving("processes", async () => {
    leaving.abort();
    await (await started?.workers)?.workers.close();
  });

  return {
    async identity(): Promise<Extractor | undefined> {
      const found = await running();
      return found && { name: "keraia-workers", version: found.version, params: hashJson({}) };
    },

    isSandboxed: async () => await (await running())?.workers.isSandboxed?.() ?? false,

    async extract({ format, bytes, deadlineMs, background = false, signal }): Promise<ExtractionOutcome> {
      if (bytes.length > FILE_BYTES) return { ok: false, reason: "too_large" };
      // A signal of its own each time: listeners must not pile up on one that lives as long as the server.
      const wanted = AbortSignal.any(signal ? [signal, leaving.signal] : [leaving.signal]);
      const end = await turns.take(background, wanted);
      if (!end) return { ok: false, reason: "worker_unavailable" };
      const work = (async (): Promise<ExtractionOutcome> => {
        const found = await running();
        if (!found) return { ok: false, reason: "worker_unavailable" };
        const mark = join(marks, sha256(bytes).slice(7));
        const crashes = existsSync(mark) ? Number(readFileSync(mark, "utf8")) || 0 : 0;
        if (crashes >= CRASHES) {
          // From here on the ledger has it, and a person who asks for another try gets one.
          rmSync(mark, { force: true });
          return { ok: false, reason: "crashed" };
        }
        mkdirSync(marks, { recursive: true, mode: 0o700 });
        writeFileSync(mark, String(crashes + 1), { mode: 0o600 });
        try {
          const outcome = await found.workers.extract({ format, bytes, deadlineMs });
          tell(outcome.ok || outcome.reason !== "worker_unavailable");
          return outcome;
        } finally {
          rmSync(mark, { force: true });
        }
      })().finally(end);
      // A worker cannot be told to stop. Whoever waits for it can, and its slot is free when it is done.
      work.catch(() => {});
      const outcome = await Promise.race([work, aborted(wanted)]);
      wanted.throwIfAborted();
      return outcome;
    },
  };
}

const aborted = (signal: AbortSignal): Promise<never> => new Promise((_, reject) => {
  if (signal.aborted) reject(signal.reason as Error);
  else signal.addEventListener("abort", () => { reject(signal.reason as Error); }, { once: true });
});

/** Without a sandbox the workers run all the same: the design allows drafts then, and no release (D-SANDBOX). `look` warns. */
export const pythonWorkers = (project: string, look: Look): StartWorkers => async () => {
  const { python } = await look();
  if (!python) return undefined;
  // Those that come later must not take the copies away that the first ones still read.
  const workers = new Confined(look, (sandbox, isFirst) => new WorkerExtractor({ project, python, sandbox, size: RUNNING, keepJobs: !isFirst }));
  return {
    version: python.version,
    workers: {
      extract: (input) => workers.use(async (extractor, isSandboxed) => {
        const outcome = await extractor.extract(input);
        return outcome.ok && !isSandboxed ? { ...outcome, unsandboxed: true } : outcome;
      }),
      isSandboxed: async () => (await look()).sandbox !== undefined, close: () => workers.close(),
    },
  };
};
