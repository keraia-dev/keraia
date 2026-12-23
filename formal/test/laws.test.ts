// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { operations } from "../diff/operations.ts";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const rows = read("LAWS.md").split("\n").filter((line) => /^\| (?!Law \|)[^|]+\|[^|]*`/.test(line)).map((line) => line.split("|").slice(1, -1));
const named = (column: number) => new Set(rows.flatMap((row) => [...row[column]!.matchAll(/`([^`]+)`/g)].map(([, name]) => name!)));

test("LAWS.md names every theorem and every operation, and none that does not exist", () => {
  assert.ok(rows.length > 20 && rows.every((row) => row.length === 3));
  const theorems = [...read("Keraia/Theorems.lean").matchAll(/^theorem (\w+)/gm)].map(([, name]) => name!);
  assert.deepEqual([...named(1)].sort(), theorems.sort());
  assert.deepEqual([...named(2)].sort(), operations.map(({ name }) => name).sort());
});

test("README.md describes every operation", () => {
  for (const { name } of operations) assert.ok(read("README.md").includes(`\`${name}\``), name);
});

test("every code file names its license", () => {
  const files = globSync("**/*.{lean,ts,toml}", { cwd: ROOT, exclude: (name) => name === ".lake" });
  assert.ok(files.length > 30);
  for (const file of files) assert.match(read(file).split("\n")[0]!, /SPDX-License-Identifier: AGPL-3\.0-only/, file);
});
