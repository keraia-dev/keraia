// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: no look at the free space before a commit; ENOSPC of a blob passed on as a fault of the server.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, readdirSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import { initProject, projectPaths } from "@keraia/kernel/project";
import type { NewEvent } from "@keraia/schema";
import { WATCH_MS } from "../../src/life/index.ts";
import { LIMITS } from "../../src/limits.ts";
import type { Core } from "../../src/ports/index.ts";
import { acquire } from "../../src/writer/index.ts";
import { systemSync } from "../../src/writer/sync.ts";
import { eventsOf } from "../commands/support.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";
import { PATIENT, bytesOf, recover, withCore } from "./support.ts";
import { withVolume } from "./volume.ts";

const MIB = 1024 * 1024;

/** A server for which the disk has as much space as the test says. */
async function withSpace() {
  const space = { bytes: 100 * 1024 * MIB };
  const root = newProject();
  const server = await startTestServer({ root, parts: { acquire: (site, deps) => acquire(site, { ...deps, free: () => space.bytes }) } });
  return { ...server, space };
}
const add = (name: string) => ({ body: { add: [name] } });

describe("WRITER-09 the disk is full", () => {
  test("WRITER-09 health warns while less than 2 GiB are free, and commands go on", PATIENT, async () => {
    const { client, seams, space } = await withSpace();
    const told = async () => (await client.call("getHealth")).ok().status.warnings;
    const warnings = async () => (await told()).map(({ code }) => code);
    assert.deepEqual(await warnings(), []);
    space.bytes = LIMITS.diskLowBytes - 1;
    seams.clock.advance(WATCH_MS);
    assert.deepEqual(await warnings(), ["disk_low"]);
    assert.match((await told())[0]!.message, /Free space.*outside.*\.keraia.*restart.*recorded.*kept/s, "what to free, what then, and that nothing is lost");
    (await client.call("changeGlossary", add("A"))).ok();
    space.bytes = LIMITS.diskLowBytes;
    seams.clock.advance(WATCH_MS);
    assert.deepEqual(await warnings(), []);
  });

  for (const noticed of ["by the next command", "without a command"]) {
    test(`WRITER-09 below 512 MiB the server only reads, before the ledger meets a full disk; noticed ${noticed}`, PATIENT, async () => {
      const { client, seams, space, root } = await withSpace();
      const before = bytesOf(root);
      space.bytes = LIMITS.diskFullBytes;
      (await client.call("changeGlossary", add("A"))).ok();
      const after = bytesOf(root);
      assert.ok(after.length > before.length);
      space.bytes--;
      if (noticed === "without a command") seams.clock.advance(WATCH_MS);
      else (await client.call("changeGlossary", add("B"))).refused("read_only");
      const { status } = (await client.call("getHealth")).ok();
      assert.deepEqual([status.state, status.reason], ["read_only", "storage_full"]);
      assert.deepEqual(bytesOf(root), after);
      const stream = await client.stream("start");
      await stream.until("caught_up");
      assert.equal(stream.ledger.length, ledgerOf(root).length, "reading goes on");
      // Free space alone does not bring it back: what was refused in between would be forgotten.
      space.bytes = LIMITS.diskLowBytes;
      seams.clock.advance(WATCH_MS);
      (await client.call("changeGlossary", add("C"))).refused("read_only");
    });
  }

  test("WRITER-09 a volume that is really full while a blob or an append is written: nothing half done counts, and the commands work after the restart", { skip: process.platform !== "darwin", ...PATIENT }, () => withVolume({}, async ({ mount }) => {
    initProject(mount, { name: "full" });
    let starts = 0;
    /** The disk of these servers is real, also when it syncs, because APFS may find out only then. */
    const start = () => {
      const seams = testSeams(`start ${starts++}`);
      return withCore({ root: mount, limits: { diskLowBytes: 0, diskFullBytes: 0 }, seams: { ...seams, sync: Object.assign(Object.create(seams.sync), { sync: systemSync().sync }) } });
    };
    const store = ({ core }: { core: Core }) => core.blobs.store("y".repeat(MIB), { class: "chat" });
    const terms = Array.from({ length: 20 }, (_, event) => Array.from({ length: 100 }, (_, term) => `${event}-${term} ${"x".repeat(180)}`));
    const command = { key: randomUUID(), fingerprint: `hmac-sha256:${"0".repeat(64)}` } as const;
    const append = ({ core }: { core: Core }) => core.journal.record((tx) => tx.append(...terms.map((added): NewEvent => ({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added, removed: [] } }))), command);

    for (const [run, code] of [[store, "read_only"], [append, "outcome_unknown"]] as const) {
      const server = await start();
      const before = bytesOf(mount);
      const fill = join(mount, "fill");
      const fd = openSync(fill, "w");
      assert.throws(() => { for (const block = Buffer.alloc(4_096, 1); ;) writeSync(fd, block); }, { code: "ENOSPC" });
      await assert.rejects(run(server), { code });
      const { status } = (await server.client.call("getHealth")).ok();
      assert.deepEqual([status.state, status.reason], ["read_only", "storage_full"]);
      if (run === store) assert.deepEqual(bytesOf(mount), before);
      assert.deepEqual(readdirSync(projectPaths(mount).blobs, { recursive: true, encoding: "utf8" }).filter((name) => name.includes(".tmp-")), []);
      await server.stop();
      closeSync(fd);
      rmSync(fill);
      if (bytesOf(mount).at(-1) !== 10) recover(mount);
      const next = await start();
      await run(next);
      await next.stop();
    }
    assert.equal(eventsOf(mount, command.key).length, terms.length);
  }));
});
