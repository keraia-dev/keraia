// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { initProject, parseConfig, parsePolicy } from "@keraia/kernel/project";
import { openProject } from "../../kernel/test/support/project.ts";

// Lives here because parsing TOML needs Bun, which the kernel must not use.
test("the files that init writes parse to exactly the defaults", () => {
  const root = mkdtempSync(join(tmpdir(), "keraia-init-"));
  try {
    initProject(root, { name: "My review 2026" });
    const config = Bun.TOML.parse(readFileSync(join(root, "keraia.toml"), "utf8"));
    const policy = Bun.TOML.parse(readFileSync(join(root, "policy.toml"), "utf8"));
    assert.deepEqual(parseConfig(config), parseConfig({ project: { name: "My review 2026" } }));
    assert.deepEqual(parsePolicy(policy), parsePolicy({ schema: "keraia/policy@1" }));
    openProject(root, { config, policy }).close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
