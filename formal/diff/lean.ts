// SPDX-License-Identifier: AGPL-3.0-only

// The Lean toolchain of this directory. ELAN_HOME is honoured; without it the toolchain is expected
// where README.md installs it, never on the user's PATH.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const ELAN_HOME = process.env["ELAN_HOME"] ?? join(homedir(), ".cache/keraia-dev/elan");

interface Result { status: number | null; output: string }

function tool(name: string, args: readonly string[], paths: readonly string[] = []): Result {
  const env = { ...process.env, ELAN_HOME, PATH: `${join(ELAN_HOME, "bin")}:${process.env["PATH"]}`, LEAN_PATH: [...paths, join(ROOT, ".lake/build/lib/lean")].join(":") };
  const { status, stdout, stderr, error } = spawnSync(join(ELAN_HOME, "bin", name), args, { cwd: ROOT, env, encoding: "utf8", maxBuffer: 2 ** 28 });
  if (error) throw error;
  return { status, output: stdout + stderr };
}

/** `path`: a directory with compiled modules, in front of the build of this directory. */
export const lean = (args: readonly string[], path?: string): Result => tool("lean", args, path === undefined ? [] : [path]);

/** Runs `Check.lean` on modules. */
export const check = (modules: readonly string[], path?: string): Result => lean(["--run", "Check.lean", ...modules], path);

/** Has the theorems of a module, with everything they mention, checked by con-leche: a kernel that shares no code with Lean's. It comes with the toolchain. */
export function checkElsewhere(module: string, theorems: readonly string[], path?: string): Result {
  const { output: prefix } = lean(["--print-prefix"]);
  const bin = join(prefix.trim(), "bin");
  const dir = mkdtempSync(join(tmpdir(), "keraia-export-"));
  try {
    const paths = [...(path === undefined ? [] : [path]), join(ROOT, ".lake/build/lib/lean")].join(":");
    const file = join(dir, "theorems.ndjson");
    const env = { ...process.env, LEAN_PATH: paths, PATH: `${bin}:${process.env["PATH"]}` };
    const exported = spawnSync("/bin/sh", ["-c", 'leanexport "$@" > "$0"', file, module, "--", ...theorems], { env, encoding: "utf8" });
    if (exported.status !== 0) return { status: exported.status, output: exported.stderr };
    const { status, stdout, stderr } = spawnSync("con-leche", ["--jobs=2", file], { env, encoding: "utf8" });
    return { status, output: stdout + stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
