// SPDX-License-Identifier: AGPL-3.0-only

// The lists before and after a command read every file every time, so nothing there can be recognised wrongly. Only the
// list for the person keeps hashes, by the times that change with every write.

import assert from "node:assert/strict";
import { closeSync, futimesSync, mkdirSync, openSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { createOriginCheck } from "@keraia/host/work";
import { WorkFolder } from "@keraia/kernel/workspace";
import { WorkTree } from "../../src/workspace/tree.ts";
import { ManualClock } from "../support/seams.ts";
import { SESSION } from "./modules.ts";
import type { Script } from "./scripted.ts";
import { PATIENT, carryOver, eventsOf, hashOf, put, refusedWith, startWork } from "./support.ts";

/** Another content of equal size, and the time of modification as it was. */
function forge(path: string, content: string): void {
  const { atimeMs, mtimeMs, size } = statSync(path);
  assert.equal(content.length, size);
  const fd = openSync(path, "r+");
  writeFileSync(fd, content);
  futimesSync(fd, atimeMs / 1000, mtimeMs / 1000);
  closeSync(fd);
}

describe("WORK-17 the list of a large work/", () => {
  test("WORK-17 a file with another content of equal size and the old time is another file, for the ledger and for the import", async () => {
    const scripts: Record<string, Script> = { forge: ({ file }) => { forge(file("paper.pdf"), "forged"); } };
    const { call, root, origin, core } = await startWork({ scripts });
    put(root, "work/paper.pdf", "genuin");
    const { mtimeMs } = statSync(join(root, "work/paper.pdf"));
    await call("shell", { command: "forge" });
    assert.ok(Math.abs(statSync(join(root, "work/paper.pdf")).mtimeMs - mtimeMs) < 1);
    const { data } = eventsOf(root, "exec.completed")[0]!;
    assert.deepEqual(data.changed.map(({ path }) => path), ["paper.pdf"]);
    const list = JSON.parse(new TextDecoder().decode(await core.blobs.read(data.after!))) as { path: string; sha256: string }[];
    assert.deepEqual(list.map(({ sha256 }) => sha256), [hashOf("forged")]);
    assert.equal(await origin(carryOver(root, "paper.pdf")), "fail");
  });

  test("WORK-17 the list for the person keeps a hash as long as nothing can have changed, and no longer", async () => {
    const { root, folder } = await startWork({ scripts: {} });
    const opened: string[] = [];
    class Counting extends WorkFolder {
      override open(...given: Parameters<WorkFolder["open"]>) { opened.push(given[0]); return super.open(...given); }
    }
    const clock = { now: () => Date.now(), monotonic: () => performance.now(), turn: () => Promise.resolve() };
    // Without the rule of two seconds, which would hide what is tested here.
    const tree = new WorkTree(new Counting(folder), clock, { coarseMs: 0 });
    put(root, "work/a", "first!");
    const hash = async (of: WorkTree) => (await of.list()).files.find(({ path }) => path === "a")!.sha256;
    assert.deepEqual([await hash(tree), await hash(tree), opened], [hashOf("first!"), hashOf("first!"), ["a"]]);
    forge(join(root, "work/a"), "second");
    assert.deepEqual([await hash(tree), opened.length], [hashOf("second"), 2]);
    // With it a file that has just changed is read each time.
    const careful = new WorkTree(new Counting(folder), clock);
    opened.length = 0;
    await hash(careful);
    await hash(careful);
    assert.equal(opened.length, 2);
  });

  test("WORK-17 too many files, or a file that nobody can read: no command, no event, and the model learns the numbers", PATIENT, async () => {
    let ran = 0;
    const { call, root, client } = await startWork({ scripts: { look: () => { ran++; } } });
    mkdirSync(join(root, "work/many"));
    for (let i = 0; i < 20_001; i++) writeFileSync(join(root, `work/many/${i}`), "");
    await assert.rejects(call("shell", { command: "look" }), refusedWith("manifest_failed", /more than 20000 files or 2147483648 bytes/));
    assert.deepEqual([ran, eventsOf(root, "exec.started").length], [0, 0]);
    const { files, truncated } = (await client.call("getWorkspace")).ok();
    assert.deepEqual([files.length, truncated], [20_000, true]);
  });

  test("WORK-17 the event lists 2,000 changes and counts the others, and the import looks into the whole list", PATIENT, async () => {
    const make: Script = ({ file }) => { for (let i = 0; i < 2_100; i++) writeFileSync(file(`f${String(i).padStart(4, "0")}`), `content ${i}`); };
    const { call, root, origin } = await startWork({ scripts: { make } });
    const { output } = await call("shell", { command: "make" });
    const { data } = eventsOf(root, "exec.completed")[0]!;
    assert.deepEqual([data.changed.length, data.changesOmitted, output["changed"]], [2_000, 100, 2_100]);
    assert.ok(!data.changed.some(({ path }) => path === "f2099"));
    assert.equal(await origin(carryOver(root, "f2099")), "fail");
  });

  test("WORK-17 an import of many files takes one look at work/, and a file that changed after it takes another", async () => {
    let looks = 0;
    const list = [{ path: "a", sha256: hashOf("late"), bytes: 4 }];
    const { core } = await startWork({ shell: { prepare: () => Promise.reject(new Error("unused")), endLeftovers: async () => 0, files: async () => { looks++; return list; } } });
    await core.journal.record((tx) => tx.append({ type: "workspace.written", actor: { kind: "kernel", version: "0" }, session: SESSION, data: { path: "a", before: null, blob: { sha256: hashOf("x"), class: "work" }, by: "ws_write" } }));
    const clock = new ManualClock(Date.now());
    const check = createOriginCheck({ ...core, clock });
    const verdict = async (content: string, changedAt: number) => (await check([{ sha256: hashOf(content), changedAt }]))[0]!.verdict;
    const begun = clock.now();
    assert.deepEqual([await verdict("late", begun + 1_000), looks], ["fail", 1]);
    clock.advance(10_000);
    assert.deepEqual([await verdict("one", begun - 3_000), await verdict("two", begun - 60_000), looks], ["pass", "pass", 1]);
    assert.equal(await verdict("late", begun + 9_000), "fail");
    assert.equal(looks, 2, "it may have come after the look");
    // Somebody sets the clock: nobody knows any more what came first.
    clock.jump(-3_600_000);
    await verdict("one", begun - 3_601_000);
    assert.equal(looks, 3);
  });

  test("WORK-17 a file that changes while the list is made leaves no list behind", async () => {
    const { call, root } = await startWork({ scripts: {}, shell: { prepare: () => Promise.reject(Object.assign(new Error("x"), { code: "manifest_failed", cause: Object.assign(new Error("x"), { name: "ManifestError" }) })), endLeftovers: async () => 0 } });
    await assert.rejects(call("shell", { command: "true" }), refusedWith("manifest_failed"));
    assert.deepEqual([eventsOf(root, "exec.started").length, eventsOf(root, "workspace.observed").length], [0, 0]);
  });
});
