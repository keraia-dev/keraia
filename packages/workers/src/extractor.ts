// SPDX-License-Identifier: AGPL-3.0-only

import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtractionOutcome, type TextExtractor, newUlid, sha256, systemRuntime } from "@keraia/kernel/core";
import { extractionProblem } from "@keraia/kernel/document";
import { ExtractionResult, check } from "@keraia/schema";
import { type Confinement, protectedPaths } from "./confinement.ts";
import { projectFolder } from "./paths.ts";
import { type PoolOptions, WorkerPool } from "./pool.ts";
import { type Python, workerCommand } from "./python.ts";
import type { Sandbox } from "./sandbox.ts";

const METHODS = { pdf: "extract.pdf", arxiv_html: "extract.arxiv_html", html: "extract.html" };
const MEMORY_BYTES = 2 * 1024 ** 3;

/** The worker reads the interpreter and the copies of documents, and writes nothing at all. */
export function extractConfinement(project: string, python: Python): Confinement {
  const jobs = projectFolder(project, ".keraia", "tmp", "jobs");
  return { read: [...python.roots, jobs], write: [], protect: protectedPaths(project), programs: python.roots, cwd: jobs };
}

/** The kernel's port for text extraction: PDFium and `html.parser` in a sandboxed Python process. */
export class WorkerExtractor implements TextExtractor {
  readonly #jobs: string;
  readonly #pool: WorkerPool;

  /** `keepJobs`: another one of this process may still be at work in the same project. */
  constructor(options: { project: string; python: Python; sandbox: Sandbox | null; keepJobs?: boolean } & Partial<Omit<PoolOptions, "sandbox">>) {
    const { project, python, keepJobs = false, ...pool } = options;
    mkdirSync(join(project, ".keraia", "tmp", "jobs"), { recursive: true, mode: 0o700 });
    const confinement = extractConfinement(project, python);
    this.#jobs = confinement.cwd;
    // Copies that a crash left behind; the project is locked, so nobody else is using them.
    if (!keepJobs) for (const name of readdirSync(this.#jobs)) rmSync(join(this.#jobs, name), { recursive: true, force: true });
    this.#pool = new WorkerPool({
      program: { command: workerCommand(python, "keraia_workers", "extract"), env: {}, confinement, memoryBytes: MEMORY_BYTES },
      version: python.version, methods: Object.values(METHODS), ...pool,
    });
  }

  async extract({ format, bytes, deadlineMs }: Parameters<TextExtractor["extract"]>[0]): Promise<ExtractionOutcome & { detail?: string }> {
    const job = join(this.#jobs, newUlid(systemRuntime));
    const path = join(job, "in", "source");
    mkdirSync(join(job, "in"), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
      const outcome = await this.#pool.request(METHODS[format], { path, sha256: sha256(bytes) }, deadlineMs);
      if (!outcome.ok) return outcome;
      const checked = check(ExtractionResult, outcome.result);
      // What the schema cannot say is for the kernel to say, which reads the text afterwards.
      const problem = checked.ok ? extractionProblem(checked.value) : `${checked.path}: ${checked.problem}`;
      return checked.ok && !problem ? { ok: true, result: checked.value } : { ok: false, reason: "invalid_output", detail: problem ?? "" };
    } finally {
      rmSync(job, { recursive: true, force: true });
    }
  }

  close(): Promise<void> { return this.#pool.close(); }
}
