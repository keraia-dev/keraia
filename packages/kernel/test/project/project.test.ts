// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { LedgerEvent } from "@keraia/schema";
import { Ledger, LedgerError, hashJson } from "../../src/core/index.ts";
import { ProjectError, initProject, projectPaths } from "../../src/project/index.ts";
import { openProject } from "../support/project.ts";
import { fakeRuntime, tempDir } from "../support/env.ts";

const config = { project: { name: "review" } };
const policy = { schema: "keraia/policy@1" };

function newProject(): string {
  const root = tempDir();
  initProject(root, { name: "review", runtime: fakeRuntime() });
  return root;
}

describe("project", () => {
  test("init creates the layout and a ledger with one event", () => {
    const root = newProject();
    for (const path of ["keraia.toml", "policy.toml", ".gitignore", "library", "out", "work", "bundles", ".keraia/ledger/events.jsonl", ".keraia/blobs", ".keraia/index", ".keraia/tmp/jobs"]) assert.ok(existsSync(join(root, path)), path);
    assert.equal(statSync(join(root, ".keraia")).mode & 0o777, 0o700);
    const [event] = Ledger.read(projectPaths(root).ledger) as [LedgerEvent<"project.initialized">];
    assert.deepEqual(event.data, { kind: "project", name: "review", format: "keraia/ledger@1" });
    assert.ok(!existsSync(join(projectPaths(root).ledger, "ledger.lock")));
  });

  test("init never overwrites: not a project, and not a file that was there before", () => {
    const root = newProject();
    assert.throws(() => initProject(root, { name: "again" }), (error: unknown) => error instanceof ProjectError && error.code === "exists");
    const used = tempDir();
    writeFileSync(join(used, "policy.toml"), "# mine");
    initProject(used, { name: "x" });
    assert.equal(readFileSync(join(used, "policy.toml"), "utf8"), "# mine");
  });

  test("init refuses a name that would break the configuration file", () => {
    for (const name of ["", 'a"b', "a\nb", "x".repeat(81)]) assert.throws(() => initProject(tempDir(), { name }), (error: unknown) => error instanceof ProjectError && error.code === "invalid_name");
  });

  test("open records configuration and policy once, and again only when they change", () => {
    const root = newProject();
    const first = openProject(root, { config, policy, runtime: fakeRuntime(2) });
    assert.deepEqual(first.ledger.events.map((event) => event.type), ["project.initialized", "config.recorded", "policy.recorded"]);
    const [, recordedConfig, recordedPolicy] = first.ledger.events as [unknown, LedgerEvent<"config.recorded">, LedgerEvent<"policy.recorded">];
    assert.equal(recordedConfig.data.hash, hashJson(recordedConfig.data.config));
    assert.equal(recordedPolicy.data.hash, hashJson(recordedPolicy.data.policy));
    assert.equal(first.configHash, recordedConfig.data.hash);
    assert.equal(first.policyHash, recordedPolicy.data.hash);
    first.close();

    const same = openProject(root, { config, policy: { ...policy, human: { sample_size: 30 } } });
    assert.equal(same.ledger.events.length, 3);
    same.close();
    const changed = openProject(root, { config, policy: { ...policy, human: { sample_size: 40 } } });
    assert.deepEqual(changed.ledger.events.slice(3).map((event) => event.type), ["policy.recorded"]);
    assert.notEqual(changed.policyHash, first.policyHash);
    changed.close();
    const back = openProject(root, { config, policy });
    assert.equal(back.ledger.events.length, 5, "returning to an earlier policy is a change too");
    back.close();
  });

  test("changing only a private field changes nothing that is recorded", () => {
    const root = newProject();
    const secret = "someone@example.org";
    const withSecret = (value: string) => ({ ...config, sources: { contact_email: value }, web: { searxng_url: `https://${value.replace("@", ".")}/` } });
    openProject(root, { config: withSecret(secret), policy }).close();
    const again = openProject(root, { config: withSecret("other@example.org"), policy });
    assert.equal(again.config.sources.contact_email, "other@example.org", "the running program still has it");
    assert.equal(again.ledger.events.length, 3);
    again.close();
    for (const entry of readdirSync(join(root, ".keraia"), { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) assert.ok(!readFileSync(join(entry.parentPath, entry.name), "utf8").includes("example.org"), entry.name);
    }
  });

  test("an invalid file leaves the project closed, unlocked and unchanged", () => {
    const root = newProject();
    assert.throws(() => openProject(root, { config, policy: { ...policy, release: { sign: false } } }));
    assert.throws(() => openProject(root, { config: { project: { name: 1 } }, policy }));
    assert.equal(Ledger.read(projectPaths(root).ledger).length, 1);
    openProject(root, { config, policy }).close();
  });

  test("a damaged ledger is refused and the lock is given back", () => {
    const root = newProject();
    const file = join(projectPaths(root).ledger, "events.jsonl");
    writeFileSync(file, readFileSync(file, "utf8").replace("review", "Review"));
    for (let i = 0; i < 2; i++) assert.throws(() => openProject(root, { config, policy }), (error: unknown) => error instanceof LedgerError && error.code === "corrupt");
  });

  test("handles issued through a project stay unique after it is reopened", () => {
    const root = newProject();
    const bytes = Uint8Array.of(1, 2, 3, 4, 5);
    const runtime = { ...fakeRuntime(3), random: (size: number) => bytes.slice(0, Math.min(size, 5)).length === size ? bytes : new Uint8Array(size).map((_, i) => i) };
    const project = openProject(root, { config, policy, runtime });
    const handle = project.handles.next("s");
    project.ledger.append([{ type: "handle.issued", actor: { kind: "kernel", version: "0.1.0" }, doc: null, data: { handle, target: { kind: "work", id: "acl:P19-1001" } } }]);
    project.close();
    const reopened = openProject(root, { config, policy, runtime });
    assert.throws(() => reopened.handles.next("s"), /no free s: handle/);
    reopened.close();
  });

  test("a folder without a project says so", () => {
    assert.throws(() => openProject(tempDir(), { config, policy }), (error: unknown) => error instanceof ProjectError && error.code === "missing");
  });
});
