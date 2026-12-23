// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { knowLedger, newProject } from "../support/project.ts";
import { carryOver, contentOf, eventsOf, hashOf, put, startWork } from "./support.ts";

const ADDRESS = "canary-contact@example.org";
const PAPER = `%PDF-1.4\nwritten by ${ADDRESS}\n%%EOF\n`;

/** A project whose settings have a private value, which the redactor takes out of every message. */
function projectWithAddress(): string {
  const root = newProject();
  const file = join(root, "keraia.toml");
  const settings = readFileSync(file, "utf8");
  writeFileSync(file, settings.replace(/contact_email = ""/, `contact_email = "${ADDRESS}"`));
  assert.ok(readFileSync(file, "utf8").includes(ADDRESS));
  knowLedger(root);
  return root;
}

describe("WORK-18 the content that is stored is the content of the file", () => {
  test("WORK-18 (a) whatever tool has written it, a copy is recognised as the agent's", async () => {
    const { call, root, origin } = await startWork({ root: projectWithAddress(), scripts: { make: ({ file }) => { writeFileSync(file("shell.pdf"), `${PAPER}s`); } } });
    await call("ws_write", { path: "written.pdf", content: PAPER });
    await call("ws_write", { path: "edited.pdf", content: "%PDF of XX" });
    await call("ws_edit", { path: "edited.pdf", expect: hashOf("%PDF of XX"), edits: [{ old: "XX", new: ADDRESS }] });
    const contents = new Map<string, string>();
    for (const name of ["written.pdf", "edited.pdf"]) {
      contents.set(name, hashOf(contentOf(root, `work/${name}`)!));
      assert.equal(await origin(carryOver(root, name)), "fail", name);
    }
    await call("shell", { command: "make" });
    assert.equal(await origin(carryOver(root, "shell.pdf")), "fail");
    for (const { data } of eventsOf(root, "workspace.written")) assert.notEqual(data.blob.sha256, contents.get(data.path), "an event never has the hash of the content");
  });

  test("WORK-18 (b) a restored file has the same bytes, and `expected` is the hash of what is on the disk", async () => {
    const { call, root, client } = await startWork({ root: projectWithAddress(), scripts: {} });
    await call("ws_write", { path: "a.pdf", content: PAPER });
    const { blob } = eventsOf(root, "workspace.written")[0]!.data;
    await call("ws_write", { path: "a.pdf", content: "other", expect: hashOf(PAPER) });
    (await client.call("restoreWorkspaceFile", { body: { path: "a.pdf", blob: blob.sha256, expected: blob.sha256 } })).refused("content_changed");
    const { file } = (await client.call("restoreWorkspaceFile", { body: { path: "a.pdf", blob: blob.sha256, expected: hashOf("other") } })).ok();
    assert.deepEqual([contentOf(root, "work/a.pdf"), file.sha256], [PAPER, hashOf(PAPER)]);
  });

  test("WORK-18 (c) a version is loaded without its salt, whole and in parts", async () => {
    const { call, client } = await startWork({ root: projectWithAddress(), scripts: {} });
    await call("ws_write", { path: "a.pdf", content: PAPER });
    const { versions } = (await client.call("getWorkspaceHistory", { params: { path: "a.pdf" } })).ok();
    const load = (headers: Record<string, string> = {}) => client.send("GET", `/v1/blobs/${encodeURIComponent(versions[0]!.blob!)}`, headers);
    assert.equal(await (await load()).text(), PAPER);
    const part = await load({ Range: "bytes=9-26" });
    assert.deepEqual([part.status, await part.text()], [206, PAPER.slice(9, 27)]);
  });

  test("WORK-18 a paper of somebody else that has the address in it is what it is", async () => {
    const { root, origin } = await startWork({ root: projectWithAddress(), scripts: {} });
    assert.equal(await origin(put(root, "library/theirs.pdf", PAPER)), "pass");
  });
});
