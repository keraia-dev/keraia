// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type WorkProblem, WorkError, readOffered } from "@keraia/kernel/workspace";
import { OF_THE_SERVER, eventsOf, hashOf, pictureOf, put, refusedWith, startWork } from "./support.ts";

const FORBIDDEN = ["../.keraia/ledger/events.jsonl", "/etc/hosts", "a/../../keraia.toml", "a/../notes.md", "./notes.md", "notes.md/", "a//b", "..", ".", "/", "a\u0000b", "a\nb", "a\\b", "C:notes.md"];

describe("WORK-14 paths in requests", () => {
  test("WORK-14 a path that leaves work/, or that the ledger does not know, reads and writes nothing", async () => {
    const { call, root, client } = await startWork({ scripts: {} });
    await call("ws_write", { path: "notes.md", content: "one" });
    await call("ws_write", { path: "notes.md", content: "two", expect: hashOf("one") });
    const blob = eventsOf(root, "workspace.written")[0]!.data.blob.sha256;
    const [before, count] = [pictureOf(root, OF_THE_SERVER), eventsOf(root, "workspace.written").length];
    for (const path of FORBIDDEN) {
      (await client.call("getWorkspaceHistory", { params: { path } })).refused("path_refused");
      (await client.call("restoreWorkspaceFile", { body: { path, blob, expected: hashOf("two") } })).refused("path_refused");
      for (const [tool, args] of [["ws_read", {}], ["ws_write", { content: "x" }], ["ws_edit", { expect: hashOf("two"), edits: [{ old: "t", new: "x" }] }]] as const) await assert.rejects(call(tool, { path, ...args }), refusedWith("path_forbidden"), `${tool} ${JSON.stringify(path)}`);
    }
    // Compared exactly, also where the volume would find the file.
    for (const path of ["NOTES.md", ".KERAIA/ledger/events.jsonl", "unknown.md", "notes.md "]) {
      (await client.call("getWorkspaceHistory", { params: { path } })).refused("not_found");
      (await client.call("restoreWorkspaceFile", { body: { path, blob, expected: null } })).refused("not_found");
    }
    (await client.call("restoreWorkspaceFile", { body: { path: "notes.md", blob: hashOf("no version"), expected: hashOf("two") } })).refused("not_found");
    for (const path of ["", "x".repeat(5_000)]) {
      (await client.call("getWorkspaceHistory", { params: { path } })).refused("invalid_request");
      (await client.call("restoreWorkspaceFile", { body: { path, blob, expected: null } })).refused("invalid_request");
    }
    const twice = await client.send("GET", "/v1/workspace/history?path=notes.md&path=..%2Fkeraia.toml");
    assert.equal(twice.status, 400);
    assert.deepEqual(pictureOf(root, OF_THE_SERVER), before);
    assert.equal(eventsOf(root, "workspace.written").length, count);
  });

  test("WORK-14 a command does not begin in a folder outside of work/", async () => {
    const { call, root } = await startWork();
    symlinkSync("../library", join(root, "work/lib"));
    for (const dir of ["..", "../library", "/tmp", "lib", "none"]) await assert.rejects(call("shell", { command: "true", dir }), refusedWith("path_forbidden"), dir);
    assert.deepEqual(eventsOf(root, "exec.started"), []);
  });

  test("WORK-14 a file is not offered as a source from a folder of the kernel or the agent, also through a link", async () => {
    const { root } = await startWork({ scripts: {} });
    put(root, "work/made.pdf", "made");
    put(root, "out/doc/review.pdf", "built");
    symlinkSync("../work", join(root, "library/inside"));
    symlinkSync("../work/made.pdf", join(root, "library/one.pdf"));
    for (const path of ["work/made.pdf", ".keraia/ledger/events.jsonl", "out/doc/review.pdf", "library/inside/made.pdf", "library/one.pdf"]) {
      assert.throws(() => readOffered(root, join(root, path), 1 << 20), (error) => error instanceof WorkError && error.code === ("path" satisfies WorkProblem), path);
    }
  });
});
