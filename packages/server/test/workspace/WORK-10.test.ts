// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { initProject } from "@keraia/kernel/project";
import { knowLedger } from "../support/project.ts";
import { PATIENT, contentOf, eventsOf, namesOf, probing, put, reachedIn, startWork } from "./support.ts";

function projectNamed(name: string): string {
  const parent = mkdtempSync(join(tmpdir(), "krp-"));
  after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, name);
  mkdirSync(root);
  initProject(root, { name: "test" });
  knowLedger(root);
  return root;
}

describe("WORK-10 the name of the project folder", () => {
  test("WORK-10 it writes no rules: the project works, everything closed is closed, and the profile is the one of any other project", PATIENT, async () => {
    const profiles = new Set<string>();
    // Not the home folder itself: on Linux it lists the way to a Python that lies in it (packages/workers/test/sandbox.test.ts, "read home").
    const atHome = mkdtempSync(join(homedir(), ".keraia-test-"));
    after(() => rmSync(atHome, { recursive: true, force: true }));
    for (const name of ["plain", 'x")) (allow default) (allow file-read* (literal "y', "$(id) `id` ${HOME} 'q' \\"]) {
      const { call, core, folder: root } = await startWork({ root: projectNamed(name) });
      put(root, "work/items.json", JSON.stringify([
        { id: "ledger", do: "read", path: join(root, ".keraia/ledger/events.jsonl") }, { id: "settings", do: "write", path: join(root, "keraia.toml") }, { id: "in the home folder", do: "read", path: atHome }, ...(process.platform === "linux" ? [] : [{ id: "home", do: "read", path: homedir() }]), { id: "create", do: "create", path: join(root, "work/new") },
      ]));
      await call("shell", { command: probing("items") });
      assert.deepEqual(namesOf(await reachedIn(core, root), true), ["create: created"], name);
      assert.equal(contentOf(root, "work/new"), "");
      const [started] = eventsOf(root, "exec.started");
      profiles.add(started!.data.sandbox.profile);
      assert.ok(!JSON.stringify(started!.data).includes(name) || name === "plain");
    }
    assert.equal(profiles.size, 1);
  });
});
