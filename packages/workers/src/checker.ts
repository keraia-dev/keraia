// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ExtractionFailure, Probability, RoleBinding, check } from "@keraia/schema";
import { type Confinement, protectedPaths } from "./confinement.ts";
import { type PoolOptions, WorkerPool } from "./pool.ts";
import { type Python, workerCommand } from "./python.ts";
import type { Sandbox } from "./sandbox.ts";

const METHOD = "support.minicheck";
const MEMORY_BYTES = 6 * 1024 ** 3;

export interface SupportItem { id: string; claim: string; document: string }
/** Scores are probabilities as decimal strings, in the order of the items. */
export type SupportOutcome = { ok: true; scores: string[] } | { ok: false; reason: ExtractionFailure; detail: string };

/** The worker reads the interpreter and the model. Texts come in messages, so it sees nothing of the project. */
export function supportConfinement(project: string, python: Python, model: string, room: string): Confinement {
  return { read: [...python.roots, model], write: [room], protect: protectedPaths(project), programs: python.roots, cwd: room };
}

/**
 * A support checker that runs on this machine (spec 9.2). `model` is a name from
 * `keraia_workers.models`, where every file is pinned; the worker verifies them before it loads one.
 * It gives a probability and no verdict: thresholds are policy, and differ between models.
 */
export class LocalChecker {
  readonly #pool: WorkerPool;
  readonly #room: string;

  constructor(options: { project: string; python: Python; sandbox: Sandbox | null; model: string; dir: string } & Partial<Omit<PoolOptions, "sandbox">>) {
    const { project, python, model, dir, ...pool } = options;
    this.#room = mkdtempSync(join(tmpdir(), "keraia-support-"));
    const env = { HOME: this.#room, TMPDIR: this.#room, HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1", TOKENIZERS_PARALLELISM: "false" };
    this.#pool = new WorkerPool({
      program: { command: workerCommand(python, "keraia_workers", "support", model, dir), env, confinement: supportConfinement(project, python, dir, this.#room), memoryBytes: MEMORY_BYTES },
      // Hashing and loading weights of 2 GB from a slow disk takes its time.
      version: python.version, methods: [METHOD], handshakeMs: 600_000, retryMs: [], ...pool,
    });
  }

  /** What `session.started` and `check.recorded` say about the checker, or why there is none. */
  async identity(): Promise<{ ok: true; binding: RoleBinding } | { ok: false; detail: string }> {
    const hello = await this.#pool.hello();
    if (typeof hello === "string") return { ok: false, detail: hello };
    const checked = check(RoleBinding, { method: "minicheck", ...hello.models[0] });
    return checked.ok ? { ok: true, binding: checked.value } : { ok: false, detail: `the worker names no model: ${checked.problem}` };
  }

  async score(items: readonly SupportItem[], deadlineMs: number): Promise<SupportOutcome> {
    const outcome = await this.#pool.request(METHOD, { items }, deadlineMs);
    if (!outcome.ok) return outcome;
    const scores = scoresFor(items, outcome.result);
    return scores ? { ok: true, scores } : { ok: false, reason: "invalid_output", detail: "the scores do not fit the items" };
  }

  async close(): Promise<void> {
    await this.#pool.close();
    rmSync(this.#room, { recursive: true, force: true });
  }
}

/** One probability for every item, in the same order, or nothing. */
export function scoresFor(items: readonly SupportItem[], result: unknown): string[] | undefined {
  const answers = (result as { items?: unknown } | null)?.items;
  if (!Array.isArray(answers) || answers.length !== items.length) return undefined;
  const scores = answers.map((answer: { id?: unknown; score?: unknown } | null, i) => (answer?.id === items[i]!.id ? answer.score : undefined));
  return scores.every((score) => check(Probability, score).ok) ? scores as string[] : undefined;
}
