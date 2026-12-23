// SPDX-License-Identifier: AGPL-3.0-only

// The rules for one file, with a link put in at every moment, are in packages/kernel/test/workspace/folder.test.ts.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { within } from "../support/wait.ts";
import { OF_THE_SERVER, contentOf, eventsOf, hashOf, pictureOf, put, refusedWith, startWork } from "./support.ts";

const ODD = ["esc\u001b[2J.md", "line\nfeed.md", "turn\u202edm.exe"];

describe("WORK-13 what a command can leave in work/", () => {
  test("WORK-13 links, pipes and odd names stop nothing and show nothing, on every route and with every tool", async () => {
    const { call, root, client } = await startWork({ scripts: { look: () => {} } });
    for (const path of ["ledger", "key", "inner/a.md", "pipe", "notes.md"]) await call("ws_write", { path, content: `was ${path}` });
    const work = join(root, "work");
    for (const path of ["ledger", "key", "inner", "pipe"]) rmSync(join(work, path), { recursive: true });
    symlinkSync("../.keraia/ledger/events.jsonl", join(work, "ledger"));
    symlinkSync(join(homedir(), ".ssh/id_ed25519"), join(work, "key"));
    symlinkSync("../.keraia", join(work, "inner"));
    execFileSync("/usr/bin/mkfifo", [join(work, "pipe")]);
    for (const name of ODD) writeFileSync(join(work, name), "odd");
    const before = pictureOf(root, OF_THE_SERVER);

    const isAlive = setInterval(() => {}, 100);
    const quickly = <T>(what: string, act: Promise<T>): Promise<T> => {
      const begun = performance.now();
      return within(act, () => `${what} does not end`).finally(() => assert.ok(performance.now() - begun < 2_000, `${what} takes ${performance.now() - begun} ms`));
    };
    const { files, truncated } = (await quickly("the list", client.call("getWorkspace"))).ok();
    assert.deepEqual(files.filter(({ kind }) => kind !== "file"), [{ path: "inner", kind: "symlink" }, { path: "key", kind: "symlink" }, { path: "ledger", kind: "symlink" }, { path: "pipe", kind: "other" }]);
    assert.deepEqual(files.filter(({ kind }) => kind === "file").map(({ path, sha256 }) => [path, sha256]), [...ODD.map((name) => [name, hashOf("odd")]), ["notes.md", hashOf("was notes.md")]].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)));
    assert.equal(truncated, false);

    const blobs = new Map(eventsOf(root, "workspace.written").map(({ data }) => [data.path, data.blob.sha256]));
    for (const path of ["ledger", "key", "inner/a.md", "pipe"]) {
      assert.equal((await quickly(path, client.call("getWorkspaceHistory", { params: { path } }))).ok().versions.length, 1);
      for (const expected of [null, hashOf(`was ${path}`)]) (await quickly(path, client.call("restoreWorkspaceFile", { body: { path, blob: blobs.get(path)!, expected } }))).refused("path_refused");
      await assert.rejects(quickly(path, call("ws_read", { path })), refusedWith("path_forbidden"), path);
      await assert.rejects(quickly(path, call("ws_write", { path, content: "x" })), refusedWith("path_forbidden"), path);
      (await quickly("health", client.call("getHealth"))).ok();
    }
    // The list of a command has the regular files and is not held up by the others.
    await quickly("a command", call("shell", { command: "look" }));
    assert.deepEqual(eventsOf(root, "workspace.observed").at(-1)!.data.changes.filter(({ after }) => after !== null).map(({ path }) => path), [...ODD].sort());
    clearInterval(isAlive);
    assert.deepEqual(pictureOf(root, OF_THE_SERVER), before);
  });

  // The path is right when it is looked at. Before it is used, a link takes the place of a folder.
  for (const step of ["work.entered", "work.checked", "work.written"]) {
    test(`WORK-13 a folder becomes a link at ${step}: nothing outside is read or written`, async () => {
      for (const act of ["ws_read", "ws_write", "restore"] as const) {
        const { call, root, client, seams } = await startWork({ scripts: {} });
        await call("ws_write", { path: "d/a.md", content: "one" });
        await call("ws_write", { path: "d/a.md", content: "two", expect: hashOf("one") });
        const { sha256 } = eventsOf(root, "workspace.written")[0]!.data.blob;
        put(root, "library/a.md", "a paper");
        const before = pictureOf(join(root, "library"));
        const swap = () => {
          renameSync(join(root, "work/d"), join(root, "work/was"));
          symlinkSync(join(root, "library"), join(root, "work/d"));
        };
        // The first folder that is entered is work/ itself.
        if (step === "work.entered") seams.steps.at(step, () => { seams.steps.at(step, swap); });
        else seams.steps.at(step, swap);
        if (act === "ws_read") {
          const read = await call("ws_read", { path: "d/a.md" }).catch((error: { content: string }) => error);
          assert.doesNotMatch(read.content, /a paper/);
        } else if (act === "ws_write") {
          await call("ws_write", { path: "d/a.md", content: "three", expect: hashOf("two") }).catch(() => {});
        } else {
          await client.call("restoreWorkspaceFile", { body: { path: "d/a.md", blob: sha256, expected: hashOf("two") } });
        }
        assert.deepEqual(pictureOf(join(root, "library")), before, act);
        assert.equal(contentOf(root, "library/a.md"), "a paper");
      }
    });
  }

  test("WORK-13 a folder that becomes a link while the files are listed is not followed", async () => {
    const { root, client, seams } = await startWork({ scripts: {} });
    mkdirSync(join(root, "work/d"));
    put(root, "work/d/a.md", "one");
    put(root, "library/a.md", "a paper");
    // `work` is entered twice: for the first folder, and on the way to `d`. Then comes `d` itself.
    let left = 3;
    const swap = () => {
      if (--left > 0) return seams.steps.at("work.entered", swap);
      renameSync(join(root, "work/d"), join(root, "was"));
      symlinkSync(join(root, "library"), join(root, "work/d"));
    };
    seams.steps.at("work.entered", swap);
    const { files } = (await client.call("getWorkspace")).ok();
    assert.equal(left, 0);
    assert.ok(!JSON.stringify(files).includes(hashOf("a paper")), JSON.stringify(files));
  });
});
