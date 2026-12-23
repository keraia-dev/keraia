// SPDX-License-Identifier: AGPL-3.0-only

// A copy of the packages and of this battery in a temporary folder, to change a rule there and see what the tests say.
// The tree itself is never touched.

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporaryFolder } from "./desk.ts";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const PACKAGES = ["schema", "kernel", "workers", "sources", "providers", "host"];

export interface Edit {
  /** From the root of the repository. */
  file: string;
  /** Has to be in the file exactly once: a rule that has moved must not be broken by accident somewhere else. */
  from: string;
  to: string;
}
export interface Outcome { /** Number of tests. */ passed: number; /** Names. */ failed: string[]; output: string }

export class Copy {
  readonly root = temporaryFolder();

  constructor() {
    for (const name of PACKAGES) cpSync(join(ROOT, "packages", name), join(this.root, "packages", name), { recursive: true, verbatimSymlinks: true });
    mkdirSync(join(this.root, "eval"));
    cpSync(join(ROOT, "eval", "cheating"), join(this.root, "eval", "cheating"), { recursive: true });
    for (const file of ["package.json", "tsconfig.base.json"]) cpSync(join(ROOT, file), join(this.root, file));
    symlinkSync(join(ROOT, "node_modules"), join(this.root, "node_modules"));
  }

  /** Makes the edits and returns what puts the files back. Throws if a text is not there exactly once. */
  edit(edits: readonly Edit[]): () => void {
    const before = new Map<string, string>();
    const undo = () => { for (const [path, text] of before) writeFileSync(path, text); };
    try {
      for (const { file, from, to } of edits) {
        const path = join(this.root, file);
        const text = readFileSync(path, "utf8");
        const count = text.split(from).length - 1;
        if (count !== 1) throw new Error(`${file} has ${count} times: ${from}`);
        if (!before.has(path)) before.set(path, text);
        writeFileSync(path, text.replace(from, () => to));
      }
    } catch (error) {
      undo();
      throw error;
    }
    return undo;
  }

  /** Runs test files with Bun, as `bun test` does in the repository. */
  test(files: readonly string[], env: Record<string, string> = {}): Outcome {
    const { stdout, stderr } = spawnSync("bun", ["test", ...files], { cwd: this.root, encoding: "utf8", env: { ...process.env, ...env, FORCE_COLOR: "0" }, maxBuffer: 1 << 28 });
    const output = `${stdout}\n${stderr}`;
    const failed = [...output.matchAll(/^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/gm)].map(([, name]) => name!);
    // An error outside of a test is counted, but has no name.
    const errors = Number(/^ *(\d+) errors?$/m.exec(output)?.[1] ?? 0);
    return { passed: Number(/^ *(\d+) pass$/m.exec(output)?.[1] ?? 0), failed: [...failed, ...Array.from({ length: errors }, () => "error outside of a test")], output };
  }

  battery(env?: Record<string, string>): Outcome {
    return this.test(readdirSync(join(this.root, "eval/cheating/test")).filter((file) => file.endsWith(".test.ts")).map((file) => `./eval/cheating/test/${file}`), env);
  }
}

/** The ID of a way at the beginning of the name of its test. */
export const idOf = (name: string): string => /^[A-Z]{3}-\d\d/.exec(name)?.[0] ?? name;
