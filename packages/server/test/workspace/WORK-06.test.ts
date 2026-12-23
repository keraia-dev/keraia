// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { contentOf, eventsOf, hashOf, put, refusedWith, startWork } from "./support.ts";

describe("WORK-06 two spellings of one file", () => {
  const pairs: [there: string, asked: string][] = [["Notes.md", "notes.md"], ["cafe\u0301.md", "caf\u00e9.md"], ["Drafts/one.md", "drafts/one.md"]];
  for (const [there, asked] of pairs) {
    test(`WORK-06 ${JSON.stringify(asked)} when the folder has ${JSON.stringify(there)}`, async (t) => {
      const { call, root, core } = await startWork({ scripts: {} });
      put(root, `work/${there}`, "of the human");
      if (!existsSync(join(root, "work", asked))) return t.skip("this volume tells the two apart");
      const names = readdirSync(join(root, "work"), { recursive: true }).sort();
      for (const args of [{ content: "agent" }, { content: "agent", expect: "absent" }, { content: "agent", expect: hashOf("of the human") }]) {
        await assert.rejects(call("ws_write", { path: asked, ...args }), refusedWith("path_forbidden", new RegExp(there.split("/")[0]!)));
      }
      await assert.rejects(call("ws_read", { path: asked }), refusedWith("path_forbidden"));
      assert.equal(contentOf(root, `work/${there}`), "of the human");
      assert.deepEqual(readdirSync(join(root, "work"), { recursive: true }).sort(), names);
      assert.deepEqual(eventsOf(root, "workspace.written"), []);

      await call("ws_write", { path: there, content: "agent", expect: hashOf("of the human") });
      const [written] = eventsOf(root, "workspace.written");
      assert.equal(new TextDecoder().decode(await core.blobs.read(written!.data.before!)), "of the human", "the text of the person can be had back");
      assert.deepEqual(readdirSync(join(root, "work"), { recursive: true }).sort(), names, "one file, under the name it had");
    });
  }

  test("WORK-06 a name of the person that nobody has recorded is kept when the agent replaces the file, and a restore brings it back", async () => {
    const { call, root, client } = await startWork({ scripts: {} });
    put(root, "work/Notes.md", "of the human");
    await call("ws_write", { path: "Notes.md", content: "agent", expect: hashOf("of the human") });
    const { versions } = (await client.call("getWorkspaceHistory", { params: { path: "Notes.md" } })).ok();
    assert.deepEqual(versions.map(({ by }) => by), ["ws_write", "unknown"]);
    (await client.call("restoreWorkspaceFile", { body: { path: "Notes.md", blob: versions[1]!.blob!, expected: hashOf("agent") } })).ok();
    assert.equal(contentOf(root, "work/Notes.md"), "of the human");
  });
});
