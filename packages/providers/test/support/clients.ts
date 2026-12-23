// SPDX-License-Identifier: AGPL-3.0-only

// Installs stand-ins for the command-line clients on a PATH of the test's own. They speak the
// protocols recorded from the real ones and misbehave on demand; the real ones are tried in
// cli-installed.test.ts.

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Confinement } from "../../src/cli/confine.ts";

/** Waits for something the package does after it has given its answer. */
export async function until(done: () => boolean): Promise<boolean> {
  for (let waited = 0; waited < 5_000 && !done(); waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
  return done();
}

/** Everything the package writes in the meantime goes to a directory of its own, so that leftovers can be counted. */
export async function inOwnTemp<T>(work: (directory: string) => Promise<T>): Promise<T> {
  const before = process.env["TMPDIR"];
  const directory = mkdtempSync(join(tmpdir(), "keraia-test-tmp-"));
  process.env["TMPDIR"] = directory;
  try {
    return await work(directory);
  } finally {
    if (before === undefined) delete process.env["TMPDIR"];
    else process.env["TMPDIR"] = before;
    rmSync(directory, { recursive: true, force: true });
  }
}
/** The directories of clients that have not ended yet. */
export const workspaces = (directory: string) => readdirSync(directory).filter((name) => name.startsWith("keraia-cli-"));

/** What one start of a stand-in saw. */
export interface Start {
  args: string[];
  env: Record<string, string>;
  files: string[];
  /** The prompt, or nothing if it never got one. */
  input?: string;
  pid: number;
  /** A process the stand-in has started. */
  helper?: number;
}

export interface Installed extends Disposable {
  env: Record<string, string>;
  /** Lets the stand-in write down what it saw. */
  confinement: Confinement;
  /** A home directory with a login, as Codex keeps it. */
  login: string;
  /** Starts that were not a rehearsal and not a question about the client itself. */
  live(): Start[];
  /** Whether the client went on working after its first answer. */
  wentOn(): boolean;
}

export function install(client: "claude" | "codex", mode = "clean"): Installed {
  const root = mkdtempSync(join(tmpdir(), "keraia-test-"));
  const bin = join(root, "bin");
  const login = join(root, "login");
  const log = join(root, "starts.jsonl");
  const went = join(root, "went-on");
  for (const path of [bin, login]) mkdirSync(path);
  writeFileSync(join(login, "auth.json"), "{}");
  const program = join(bin, client);
  writeFileSync(program, `#!/bin/sh\nexec '${process.execPath}' '${join(import.meta.dirname, `stand-in-${client}.ts`)}' '${mode}' '${log}' '${went}' "$@"\n`);
  chmodSync(program, 0o755);
  return {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: "/nonexistent-home", CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-LIVETOKEN", KERAIA_CODEX_HOME: login, ANTHROPIC_API_KEY: "other-key-1", OPENAI_API_KEY: "other-key-2", SSH_AUTH_SOCK: "/private/agent", CLAUDE_CODE_EXTRA_BODY: "{}" },
    login, confinement: { open: { write: [root] } },
    live() {
      const starts = new Map<number, Start>();
      for (const line of existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []) {
        const entry = JSON.parse(line) as Start;
        starts.set(entry.pid, { ...starts.get(entry.pid), ...entry });
      }
      return [...starts.values()];
    },
    wentOn: () => existsSync(went),
    [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }),
  };
}
