// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { contentOf, eventsOf, gate, hashOf, put, startWork } from "./support.ts";

describe("WORK-07 the person restores a file", () => {
  test("WORK-07 not while a command runs, and afterwards the command is not said to have done it", async () => {
    const held = gate();
    const { call, root, client } = await startWork({ scripts: { wait: () => held.wait() } });
    await call("ws_write", { path: "a.md", content: "one" });
    await call("ws_write", { path: "a.md", content: "two", expect: hashOf("one") });
    const first = eventsOf(root, "workspace.written")[0]!.data.blob.sha256;
    const running = call("shell", { command: "wait" });
    await held.arrived;
    const body = { path: "a.md", blob: first, expected: hashOf("two") };
    (await client.call("restoreWorkspaceFile", { body })).refused("workspace_busy");
    assert.equal(contentOf(root, "work/a.md"), "two");
    // Another act of the agent waits for its turn instead.
    const waiting = call("ws_write", { path: "b.md", content: "b" });
    held.open();
    await running;
    await waiting;
    const answer = (await client.call("restoreWorkspaceFile", { body })).ok();
    assert.deepEqual([answer.changed, answer.file.sha256, answer.file.changedBy, answer.file.bytes], [true, hashOf("one"), "human", 3]);
    assert.equal(contentOf(root, "work/a.md"), "one");
    const order = eventsOf(root, "exec.completed").concat(eventsOf(root, "workspace.written") as never).sort((a, b) => a.seq - b.seq);
    assert.deepEqual(order.map(({ data }) => ("changed" in data ? data.changed : (data as { path: string }).path)), ["a.md", "a.md", [], "b.md", "a.md"], order.map(({ type }) => type).join());
    const restored = eventsOf(root, "workspace.written").at(-1)!;
    assert.deepEqual([restored.data.by, restored.actor.kind, restored.data.blob.sha256], ["restore", "human", first]);
  });

  test("WORK-07 a file that is not the one the person saw is not replaced", async () => {
    const { call, root, client } = await startWork({ scripts: {} });
    await call("ws_write", { path: "a.md", content: "one" });
    const blob = eventsOf(root, "workspace.written")[0]!.data.blob.sha256;
    put(root, "work/a.md", "in an editor");
    for (const expected of [hashOf("one"), null, hashOf("else")]) {
      const { details } = (await client.call("restoreWorkspaceFile", { body: { path: "a.md", blob, expected } })).refused("content_changed");
      assert.deepEqual(details, { sha256: hashOf("in an editor") });
    }
    assert.equal(contentOf(root, "work/a.md"), "in an editor");
    assert.equal(eventsOf(root, "workspace.written").length, 1);

    // The version of the person was in no event. It is now, and can be had back in the same way.
    const key = randomUUID();
    const body = { path: "a.md", blob, expected: hashOf("in an editor") };
    assert.equal((await client.call("restoreWorkspaceFile", { body, key })).ok().changed, true);
    const { versions } = (await client.call("getWorkspaceHistory", { params: { path: "a.md" } })).ok();
    assert.deepEqual(versions.map(({ by }) => by), ["restore", "unknown", "ws_write"]);
    assert.equal((await client.call("restoreWorkspaceFile", { body: { path: "a.md", blob: versions[1]!.blob!, expected: hashOf("one") } })).ok().changed, true);
    assert.equal(contentOf(root, "work/a.md"), "in an editor");

    const again = await client.call("restoreWorkspaceFile", { body, key });
    assert.deepEqual([again.ok().changed, again.headers.get("Idempotency-Replayed"), contentOf(root, "work/a.md")], [true, "true", "in an editor"], "a repeated request does nothing");
    const same = (await client.call("restoreWorkspaceFile", { body: { path: "a.md", blob: versions[1]!.blob!, expected: hashOf("anything") } })).ok();
    assert.equal(same.changed, false, "the file has that content already");
  });

  test("WORK-07 a deleted file comes back only if the person knows that it is gone", async () => {
    const { call, root, client } = await startWork({ scripts: { remove: async ({ file }) => { (await import("node:fs")).rmSync(file("a.md")); } } });
    await call("ws_write", { path: "a.md", content: "one" });
    await call("shell", { command: "remove" });
    const { versions } = (await client.call("getWorkspaceHistory", { params: { path: "a.md" } })).ok();
    assert.deepEqual(versions.map(({ by, blob }) => [by, blob === null]), [["shell", true], ["ws_write", false]]);
    const blob = versions[1]!.blob!;
    const { details } = (await client.call("restoreWorkspaceFile", { body: { path: "a.md", blob, expected: hashOf("one") } })).refused("content_changed");
    assert.deepEqual(details, {});
    (await client.call("restoreWorkspaceFile", { body: { path: "a.md", blob, expected: null } })).ok();
    assert.equal(contentOf(root, "work/a.md"), "one");
  });
});
