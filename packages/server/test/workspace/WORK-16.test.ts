// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { initProject } from "@keraia/kernel/project";
import { sandboxed } from "../../src/outside/shell.ts";
import { knowLedger, newProject } from "../support/project.ts";
import { PATIENT, eventsOf, real, refusedWith, startWork } from "./support.ts";

const MIB = 1 << 20;

/** A project on a small volume of its own, or `undefined` where there is no tool for one. */
function smallProject(mib: number): string {
  const parent = real(mkdtempSync(join(tmpdir(), "krv-")));
  const mount = join(parent, "v");
  mkdirSync(mount);
  execFileSync("hdiutil", ["create", "-size", `${mib}m`, "-fs", "APFS", "-volname", "KeraiaTest", join(parent, "v.dmg")], { stdio: "ignore" });
  execFileSync("hdiutil", ["attach", "-nobrowse", "-mountpoint", mount, join(parent, "v.dmg")], { stdio: "ignore" });
  after(() => {
    execFileSync("hdiutil", ["detach", "-force", mount], { stdio: "ignore" });
    rmSync(parent, { recursive: true, force: true });
  });
  const root = join(mount, "p");
  mkdirSync(root);
  initProject(root, { name: "test" });
  knowLedger(root);
  return root;
}

describe("WORK-16 a command uses up the machine", () => {
  test("WORK-16 it fills the volume: it is stopped, the ledger still takes a decision, and nothing is deleted", { ...PATIENT, skip: process.platform === "darwin" ? false : "needs a disk image of macOS" }, async () => {
    const root = smallProject(200);
    const site = { root: real(root), config: { sources: { library: [] } } } as unknown as Parameters<typeof sandboxed>[0];
    const { call, client, origin } = await startWork({ root, start: sandboxed(site, { freeBytes: 60 * MIB }), limits: { diskLowBytes: 2 * MIB, diskFullBytes: MIB } });
    const { content, output } = await call("shell", { command: "i=0; while head -c 4000000 /dev/zero > big$i; do i=$((i+1)); sleep 0.05; done; sleep 30", timeout_s: 50 });
    assert.equal(output["stopped"], "disk_low", content);
    assert.match(content, /the disk is almost full/);
    const { data } = eventsOf(root, "exec.completed")[0]!;
    // Its files are counted and not stored once more, which would take the room that is left.
    assert.deepEqual([data.stopped, data.changed.length], ["disk_low", 0]);
    assert.ok(data.changesOmitted! > 5);
    const { files } = (await client.call("getWorkspace")).ok();
    const big = files.filter(({ path }) => path.startsWith("big"));
    assert.ok(big.length > 5 && big.every(({ path, bytes }) => statSync(join(root, "work", path)).size === bytes), "the person sees what the files take");
    assert.equal((await client.call("changeGlossary", { body: { add: ["a decision"] } })).ok().changed, true);
    await assert.rejects(call("shell", { command: "echo x > more" }), refusedWith("limit_reached", /disk is almost full/));
    assert.ok(!existsSync(join(root, "work/more")));
    renameSync(join(root, "work/big0"), join(root, "library/big0"));
    assert.equal(await origin(join(root, "library/big0")), "fail", "the list has them, so none of them becomes a source");
  });

  test("WORK-16 it starts processes without end: it gets no more than its share, and all of them end", PATIENT, async () => {
    const root = newProject();
    const { call } = await startWork({ root });
    // A loop with an end: 800 are asked for, 256 more than the person has are allowed. Meanwhile others begin and end, too.
    const nap = `sleep 20.${process.pid}`;
    const { output } = await call("shell", { command: `i=0; while [ $i -lt 800 ]; do ${nap} & i=$((i+1)); echo $i > count; done; echo all` });
    const begun = Number(readFileSync(join(root, "work/count"), "utf8"));
    assert.ok(begun > 50 && begun < 500, `${begun} were begun`);
    assert.deepEqual(execFileSync("/bin/ps", ["-axo", "command="], { encoding: "utf8" }).split("\n").filter((line) => line === nap), []);
    // On Linux they end with the namespace of the command, and nobody can count them (packages/workers/test/exec.test.ts).
    if (process.platform === "darwin") assert.ok((output["leftovers"] as number) > 50 && (output["leftovers"] as number) < 500, JSON.stringify(output));
    const { data } = eventsOf(root, "exec.completed")[0]!;
    assert.equal(data.leftovers, output["leftovers"]);
    assert.match((await call("shell", { command: "echo next" })).content, /next/);
  });
});
