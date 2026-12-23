// SPDX-License-Identifier: AGPL-3.0-only

// A shell without a sandbox and without processes: a command is a function of the test. The lists of files are the real
// ones. For everything that is about the order of events and the content of files; what a sandbox holds back is tested
// with the real one.

import { mkdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { type ManifestLimits, compareManifests, scanFolder } from "@keraia/workers";
import type { FinishedRun, ShellPort } from "../../src/ports/index.ts";

export interface Act {
  /** Path of a file in `work/`, whose folder exists. */
  file(path: string): string;
  readonly signal: AbortSignal;
  out(text: string | Uint8Array): void;
}
export type Script = (act: Act) => Promise<Partial<FinishedRun> | void> | Partial<FinishedRun> | void;

export interface ScriptedShell extends ShellPort {
  /** Runs that were asked to end what an earlier process left. */
  readonly ended: string[];
}

const PROFILE = `sha256:${"0".repeat(64)}` as const;
const coded = (code: string, cause: Error) => Object.assign(new Error(cause.message, { cause }), { code });

export function scriptedShell(root: string, scripts: Readonly<Record<string, Script>>, limits?: ManifestLimits): ScriptedShell {
  const work = join(realpathSync.native(root), "work");
  const scan = () => scanFolder(work, limits).catch((error: Error) => { throw coded("manifest_failed", error); });
  const ended: string[] = [];
  let isBusy = false;
  return {
    ended,
    async prepare({ command, dir, timeoutMs, abort }) {
      if (isBusy) throw coded("busy", new Error("another command is running"));
      isBusy = true;
      const before = await scan().catch((error: unknown) => { isBusy = false; throw error; });
      return {
        facts: { dir: dir ?? ".", sandbox: { kind: "sandbox-exec", version: "0", profile: PROFILE }, env: PROFILE, timeoutMs, memoryLimited: false },
        before,
        cancel: () => { isBusy = false; },
        async start() {
          const output: Uint8Array[] = [];
          try {
            const script = scripts[command];
            if (!script) throw new Error(`the test has no script for the command ${command}`);
            const said = await script({
              file: (path) => { mkdirSync(dirname(join(work, path)), { recursive: true }); return join(work, path); },
              signal: abort ?? new AbortController().signal, out: (text) => { output.push(new Uint8Array(Buffer.from(text))); },
            });
            const list = await scan().then((after) => ({ after, changes: compareManifests(before, after) }), (error: Error) => ({ unlisted: error.message, changes: [] }));
            const isAborted = abort?.aborted === true;
            return {
              ...list, ...(isAborted ? { signal: "SIGTERM", stopped: "aborted" as const } : { exit: 0 }), timedOut: false, durationMs: 1,
              stdout: new Uint8Array(Buffer.concat(output)), stderr: new Uint8Array(), truncated: false, dropped: 0, leftovers: 0, ...said,
            };
          } finally {
            isBusy = false;
          }
        },
      };
    },
    async endLeftovers(run) { ended.push(run); return 0; },
    sandbox: async () => ({ active: true, kind: "sandbox-exec", version: "0" }),
    files: scan,
  };
}
