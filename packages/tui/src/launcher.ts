// SPDX-License-Identifier: AGPL-3.0-only

import { spawn } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { transportCopy as t } from "./copy.ts";

export function findProject(folder: string): string {
  let path = realpathSync(folder);
  while (!statSync(join(path, "keraia.toml"), { throwIfNoEntry: false })?.isFile()) {
    const parent = dirname(path);
    if (parent === path) throw { code: "project_missing", message: t.noProject };
    path = parent;
  }
  return path;
}

export type Offer = { run: string[]; isLauncher: boolean; effect?: string };

/** For output that is still in the pipes after the exit, when somebody else keeps them open. */
const REST_MS = 1000;

/** Waits for the exit, not for the end of the output: a server that the program leaves behind may have inherited it. */
function execute(run: string[], cwd: string, signal: AbortSignal) {
  return new Promise<{ exit: number; stdout: string; stderr: string }>((resolve, reject) => {
    // Only a callback of the event loop is safe: called from elsewhere, Bun 1.4 can emit all events of a quick child
    // before `spawn` returns, and nobody hears them.
    setImmediate(() => {
      try {
        const child = spawn(run[0]!, run.slice(1), { cwd, signal, stdio: ["ignore", "pipe", "pipe"], shell: false });
        let stdout = "", stderr = "";
        child.stdout.setEncoding("utf8").on("data", part => { stdout += part; });
        child.stderr.setEncoding("utf8").on("data", part => { stderr += part; });
        let rest: ReturnType<typeof setTimeout> | undefined;
        const finish = () => {
          clearTimeout(rest);
          child.stdout.destroy();
          child.stderr.destroy();
          resolve({ exit: child.exitCode ?? -1, stdout, stderr });
        };
        const exited = () => { rest ??= setTimeout(finish, REST_MS); };
        child.once("error", reject).once("exit", exited).once("close", finish);
        if (child.exitCode !== null || child.signalCode !== null) exited();
      } catch (error) { reject(error); }
    });
  });
}

export async function runLauncher(root: string, signal: AbortSignal, offer?: Offer): Promise<void> {
  const run = offer?.run ?? ["keraia", "serve", "--detach"];
  if (!Array.isArray(run) || !run[0] || run.some(arg => typeof arg !== "string" || arg.includes("\0"))) {
    throw { code: "invalid_launcher", message: t.invalidLauncher };
  }
  const { exit, stdout, stderr } = await execute(run, root, signal).catch(() => {
    throw { code: "launch_failed", message: t.launcher, offer };
  });
  const details = { exit, output: stdout + stderr };
  if (offer && !offer.isLauncher) {
    if (exit !== 0) throw { code: "command_failed", message: t.launchExit(exit), details, offer };
    return runLauncher(root, signal);
  }
  let line;
  try { line = JSON.parse(stdout); } catch { /* Include the unexpected output in details. */ }
  if (line?.ok === false && line.error?.message) throw line.error;
  if (exit !== 0 || line?.ok !== true) throw { code: "invalid_launcher", message: t.invalidLauncher, details, offer };
}
