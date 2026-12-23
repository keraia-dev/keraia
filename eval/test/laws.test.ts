// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const EVAL = join(import.meta.dirname, "..");

test("every law names a test that exists", () => {
  const laws = readFileSync(join(EVAL, "LAWS.md"), "utf8").split("\n").filter((line) => /^\| E\d+\. /.test(line));
  assert.deepEqual(laws.map((law) => Number(/\d+/.exec(law)![0])), laws.map((_, i) => i + 1));
  for (const law of laws) {
    const [, file, name] = /\| `([^`]+)`: "(.+)" \|$/.exec(law) ?? [];
    assert.ok(file && name && readFileSync(join(EVAL, file), "utf8").includes(name), law);
  }
});
