// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { appendFileSync, linkSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { PATIENT, contentOf, eventsOf, hashOf, pictureOf, put, refusedWith, startWork } from "./support.ts";

/** By the server and by the shell for itself. */
const WRITTEN = [".keraia", "work/.home", "work/.tmp"];

describe("WORK-09 a second name for a protected file", () => {
  test("WORK-09 no command runs and no tool writes while work/ has one", PATIENT, async () => {
    const { call, root, client } = await startWork();
    await call("ws_write", { path: "notes.md", content: "agent" });
    put(root, "library/paper.txt", "paper");
    put(root, "out/doc/review.tex", "built");
    for (const [index, target] of ["library/paper.txt", "out/doc/review.tex", "keraia.toml", ".keraia/ledger/head"].entries()) {
      const name = `second-${index}.md`;
      const before = pictureOf(root, WRITTEN);
      linkSync(join(root, target), join(root, "work", name));
      const content = contentOf(root, target)!;
      await assert.rejects(call("shell", { command: `echo x >> ${name}` }), refusedWith("manifest_failed", /hard link/), target);
      for (const args of [{ content: "x" }, { content: "x", expect: hashOf(content) }]) await assert.rejects(call("ws_write", { path: name, ...args }), refusedWith("path_forbidden", /hard link/), target);
      await assert.rejects(call("ws_edit", { path: name, expect: hashOf(content), edits: [{ old: content.slice(0, 3), new: "x" }] }), refusedWith("path_forbidden", /hard link/), target);
      await assert.rejects(call("ws_read", { path: name }), refusedWith("path_forbidden", /hard link/), target);
      assert.equal(contentOf(root, target), content, target);
      (await client.call("getWorkspace")).ok();
      // Only the person can take it away.
      rmSync(join(root, "work", name));
      assert.deepEqual(pictureOf(root, WRITTEN), before);
    }
    assert.deepEqual(eventsOf(root, "exec.started"), [], "nothing was started");
    await call("shell", { command: "echo x >> notes.md" });
    assert.equal(contentOf(root, "work/notes.md"), "agentx\n");
  });

  test("WORK-09 a restored file is a copy: what happens to it later does not reach the stored version", async () => {
    const { call, root, core, client } = await startWork({ scripts: {} });
    await call("ws_write", { path: "a.md", content: "one" });
    await call("ws_write", { path: "a.md", content: "two", expect: hashOf("one") });
    const { blob } = eventsOf(root, "workspace.written")[0]!.data;
    (await client.call("restoreWorkspaceFile", { body: { path: "a.md", blob: blob.sha256, expected: hashOf("two") } })).ok();
    assert.equal(statSync(join(root, "work/a.md")).nlink, 1);
    appendFileSync(join(root, "work/a.md"), " and more");
    assert.equal(new TextDecoder().decode(await core.blobs.read(blob)), "one");
  });
});
