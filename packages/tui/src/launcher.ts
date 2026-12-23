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

export async function runLauncher(root: string, signal: AbortSignal, offer?: Offer): Promise<void> {
  const run = offer?.run ?? ["keraia", "serve", "--detach"];
  if (!Array.isArray(run) || !run[0] || run.some(arg => typeof arg !== "string" || arg.includes("\0"))) {
    throw { code: "invalid_launcher", message: t.invalidLauncher };
  }
  let stdout = "", stderr = "";
  const exit = await new Promise<number>((resolve, reject) => {
    const child = spawn(run[0]!, run.slice(1), { cwd: root, signal, stdio: ["ignore", "pipe", "pipe"], shell: false });
    child.stdout.setEncoding("utf8").on("data", part => { stdout += part; });
    child.stderr.setEncoding("utf8").on("data", part => { stderr += part; });
    child.once("error", () => reject({ code: "launch_failed", message: t.launcher, offer }));
    child.once("close", code => resolve(code ?? -1));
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
