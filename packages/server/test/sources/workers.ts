// SPDX-License-Identifier: AGPL-3.0-only

// The extractor of the server over processes that misbehave as the file they get tells them to.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after } from "node:test";
import type { ExtractionOutcome } from "@keraia/kernel/core";
import { type PoolOptions, WorkerPool } from "@keraia/workers";
import { tempDir } from "../../../kernel/test/support/env.ts";
import type { StartWorkers } from "../../src/outside/extractor.ts";

const SCRIPT = join(import.meta.dirname, "../../../workers/test/support/bad-worker.ts");
const RESULT = { text: "Words enough for a text. ".repeat(20).trim(), pages: [], sections: [], references: null, citations: [], extractor: { name: "fake", version: "1", params: `sha256:${"0".repeat(64)}` } };

/** `first`: how the processes start. `starts`: how many did. */
export function badWorkers(first = "", options: Partial<PoolOptions> = {}): { start: StartWorkers; starts(): number } {
  const dir = tempDir();
  const counter = join(dir, "starts");
  return {
    starts: () => (existsSync(counter) ? Number(readFileSync(counter, "utf8")) : 0),
    async start() {
      // No sandbox: the protocol is the same without one, and packages/workers proves the rest.
      const pool = new WorkerPool({
        sandbox: null, version: "1", methods: ["do"], retryMs: [1, 2], graceMs: 50,
        program: { command: [process.execPath, SCRIPT, first, counter], env: {}, memoryBytes: 2 ** 30, confinement: { read: [], write: [], protect: [], programs: "any", cwd: dir } }, ...options,
      });
      after(() => pool.close());
      return {
        version: "1",
        workers: {
          async extract({ bytes, deadlineMs }): Promise<ExtractionOutcome> {
            const said = await pool.request("do", { what: new TextDecoder().decode(bytes) }, deadlineMs);
            return said.ok ? { ok: true, result: RESULT as unknown as Extract<ExtractionOutcome, { ok: true }>["result"] } : said;
          },
          close: () => pool.close(),
        },
      };
    },
  };
}
