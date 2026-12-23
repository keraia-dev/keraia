// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

export const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString("utf8");
export const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);

/** A project with something to lose in every place, at its canonical path. */
export function project(parent = tmpdir()): string {
  const root = realpathSync.native(mkdtempSync(join(parent, "kw-")));
  after(() => rmSync(root, { recursive: true, force: true }));
  const files = { ".keraia/ledger/events.jsonl": "ledger", "keraia.toml": "settings", "library/paper.txt": "paper", "out/doc/review.tex": "built", "work/notes.md": "notes", "work/data/a.csv": "1,2\n" };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

/** Every entry of a folder with its kind and content, read without the code under test. */
export function picture(dir: string, below = ""): Record<string, string> {
  return Object.assign({}, ...readdirSync(join(dir, below)).sort().map((name) => {
    const path = join(below, name);
    const stat = lstatSync(join(dir, path));
    if (stat.isDirectory()) return { [`${path}/`]: "folder", ...picture(dir, path) };
    if (stat.isSymbolicLink()) return { [path]: `link to ${readlinkSync(join(dir, path))}` };
    return { [path]: stat.isFile() ? createHash("sha256").update(readFileSync(join(dir, path))).digest("hex") : "special" };
  })) as Record<string, string>;
}
