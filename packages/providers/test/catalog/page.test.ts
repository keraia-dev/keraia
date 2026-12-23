// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { DEFAULT_AUDITOR } from "../../src/index.ts";
import { PAGE, TABLES, withTables } from "./page.ts";

describe("docs/providers.md", () => {
  const page = readFileSync(PAGE, "utf8");
  test("says of every service what its entry says", () => {
    for (const name of Object.keys(TABLES)) assert.ok(page.includes(`<!-- ${name} -->`) && page.includes(`<!-- /${name} -->`), name);
    assert.equal(withTables(page), page, "run: bun packages/providers/test/catalog/page.ts");
  });
  test("names the default auditor as it is", () => {
    assert.ok(page.includes(`service = "${DEFAULT_AUDITOR.service}"`) && page.includes(`model = "${DEFAULT_AUDITOR.model}"`));
  });
});
