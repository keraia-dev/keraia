// SPDX-License-Identifier: AGPL-3.0-only

import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";

/** An interpreter with the `keraia-workers` package, and what it has to read. The executable is in the list because it can lead to its installation by links. */
export interface Python {
  executable: string;
  /** Version of `keraia-workers`. */
  version: string;
  roots: string[];
}

export class PythonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PythonError";
  }
}

const DESCRIBE = "import json, os, sys, keraia_workers as k; print(json.dumps({'version': k.__version__, 'roots': [sys.prefix, sys.base_prefix, os.path.dirname(os.path.dirname(k.__file__))]}))";

/** `-I`: neither the environment, nor the user's packages, nor files in the current folder decide what is imported. */
export async function findPython(executable: string): Promise<Python> {
  if (!isAbsolute(executable)) throw new PythonError(`the Python interpreter must be given by an absolute path, got ${JSON.stringify(executable)}`);
  try {
    const { stdout } = await promisify(execFile)(executable, ["-I", "-c", DESCRIBE], { env: {}, cwd: "/", timeout: 60_000 });
    const found = JSON.parse(stdout) as { version: string; roots: string[] };
    return { executable, version: found.version, roots: [...new Set([...found.roots, executable])].sort() };
  } catch (error) {
    throw new PythonError(`${executable} does not run keraia-workers: ${(error as Error).message.split("\n").slice(0, 3).join(" ")}`);
  }
}

export const workerCommand = (python: Python, module: string, ...args: string[]): string[] => [python.executable, "-I", "-m", module, ...args];
