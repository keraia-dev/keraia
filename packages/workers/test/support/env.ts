// SPDX-License-Identifier: AGPL-3.0-only
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { type Python, type Sandbox, detectSandbox, findPython } from "../../src/index.ts";

const EXECUTABLE = process.env["KERAIA_PYTHON"] ?? join(import.meta.dirname, "../../../../py/.venv/bin/python");

/** These tests are a release criterion: without Python or a sandbox they fail, they are never skipped. */
export async function testPython(): Promise<Python> {
  if (!existsSync(EXECUTABLE)) throw new Error(`${EXECUTABLE} is missing: run \`uv sync\` in py/ or set KERAIA_PYTHON`);
  return await findPython(EXECUTABLE);
}

export async function testSandbox(python: Python): Promise<Sandbox> {
  const status = await detectSandbox(python);
  if (!status.active) throw new Error(`no sandbox here (${status.reason}): ${status.detail}`);
  after(() => status.sandbox.close());
  return status.sandbox;
}

/** Bun gives a test 5 seconds, and kills what it has started when they are over. On a busy machine that is not enough for a few processes. */
export const PATIENT = { timeout: 60_000 };

/** On Linux every confined process has an empty `/tmp` of its own, so a project there would prove nothing. */
const TEMPORARY = process.platform === "linux" ? "/var/tmp" : tmpdir();

export function tempDir(parent = TEMPORARY): string {
  const dir = realpathSync(mkdtempSync(join(parent, "keraia-w-")));
  after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A project as the kernel lays it out, with a recognisable file in every place. */
export function tempProject(dir = tempDir(), name = "project"): string {
  const project = join(dir, name);
  const files = {
    ".keraia/ledger/events.jsonl": "ledger", ".keraia/ledger/head": "head", ".keraia/blobs/sha256/ab/cd": "blob", ".keraia/index/fts.sqlite": "index", ".keraia/run/keep": "",
    ".keraia/tmp/jobs/other/in/source": "another document", "keraia.toml": "configuration", "policy.toml": "policy", "INSTRUCTIONS.md": "instructions",
    "bundles/old.zip": "bundle", "library/paper.pdf": "paper", "out/doc/review.tex": "built text", "work/notes.md": "notes",
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), text);
  }
  return project;
}
