// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: the event before the sync of the folder; an existing file counts without a look at its bytes; an existing
// blob counts without a sync of its folder. WRITER-05 has the states that a power cut leaves.

import assert from "node:assert/strict";
import { fstatSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { describe, test } from "node:test";
import { BlobStore, KERNEL_ACTOR, sha256 } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import type { BlobRef } from "@keraia/schema";
import type { Core } from "../../src/ports/index.ts";
import { newProject } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { assertBlobs, eventsFile, projectWithClaims, withCore } from "./support.ts";

const CONTENT = "The same bytes every time.";
/** Without a salt, so that the same content has the same hash. */
const PUBLIC = { class: "public" } as const;
/** An event that names a blob. */
const write = (core: Core, content: BlobRef) => core.journal.record((tx) => tx.append({ type: "bibliography.recorded", actor: KERNEL_ACTOR, data: { bibliography: "01MAH21YM0CXA6HMNSRCPSAD66", file: content.sha256, format: "bib", parser: "bibtex@1", entries: content, count: 1 } }));

/** A server whose syncs are named after what they were for, together with the moment when an event is there. */
async function observed(root: string, seed: string) {
  const { blobs, internal } = projectPaths(root);
  const log: string[] = [];
  const nameOf = (fd: number): string => {
    const { ino } = fstatSync(fd);
    const folder = dirname(new BlobStore(blobs).path(sha256(CONTENT)));
    const places = { ledger: eventsFile(root), shard: folder, hashes: dirname(folder), blobs, internal };
    const found = Object.entries(places).find(([, path]) => statSync(path, { throwIfNoEntry: false })?.ino === ino);
    // The blob still has its temporary name.
    return found?.[0] ?? (fstatSync(fd).isFile() ? "content" : "another folder");
  };
  const seams = testSeams(seed);
  const sync = Object.assign(Object.create(seams.sync), { sync(fd: number) { log.push(nameOf(fd)); } });
  const server = await withCore({ root, seams: { ...seams, sync } });
  return { ...server, log };
}

describe("WRITER-19 blob and event out of step", () => {
  test("WRITER-19 content, name and every new folder are synced in this order, and then the event", async () => {
    const root = newProject();
    const first = await observed(root, "first");
    const logged = async ({ core, log }: typeof first) => {
      log.length = 0;
      await write(core, await core.blobs.store(CONTENT, PUBLIC));
      return log.slice();
    };
    const fresh = await logged(first);
    assert.deepEqual(new Set(fresh), new Set(["internal", "blobs", "hashes", "content", "shard", "ledger"]), "every folder on the way is new");
    assert.deepEqual(fresh.slice(-3), ["content", "shard", "ledger"]);
    await first.stop();

    // Whoever stored it before may have died between the rename and the sync, so an existing file proves nothing.
    const existing = await logged(await observed(root, "second"));
    assert.ok(!existing.includes("content") && existing.includes("shard"), existing.join());
    assert.equal(existing.at(-1), "ledger");
  });

  test("WRITER-19 in a folder that is known already the new name is synced all the same", async () => {
    const root = newProject();
    const { core, log } = await observed(root, "first");
    await core.blobs.store(CONTENT, PUBLIC);
    rmSync(new BlobStore(projectPaths(root).blobs).path(sha256(CONTENT)));
    log.length = 0;
    await write(core, await core.blobs.store(CONTENT, PUBLIC));
    assert.deepEqual(log, ["content", "shard", "ledger"]);
  });

  for (const [name, planted] of [["an empty file", ""], ["other bytes", "Other bytes, just as long."]] as const) {
    test(`WRITER-19 ${name} at the path of a blob never counts: reading says so, and storing puts it right`, async () => {
      const { root } = projectWithClaims(1);
      const { core } = await withCore({ root });
      const blob = await core.blobs.store(CONTENT, PUBLIC);
      const path = new BlobStore(projectPaths(root).blobs).path(blob.sha256);
      rmSync(path);
      await assert.rejects(core.blobs.read(blob), { name: "BlobError", code: "missing" });
      writeFileSync(path, planted);
      await assert.rejects(core.blobs.read(blob), { name: "BlobError", code: "corrupt" });
      // The kernel reads the texts of sources through the same store, so no anchor is computed on such bytes.
      await assert.rejects(core.journal.record((tx) => { tx.kernel.blobs.getText(blob); }), { name: "BlobError", code: "corrupt" });
      const { events } = await write(core, await core.blobs.store(CONTENT, PUBLIC));
      assert.equal(readFileSync(path, "utf8"), CONTENT);
      assert.equal(new TextDecoder().decode(await core.blobs.read(blob)), CONTENT);
      assertBlobs(root, events, "stored again");
    });
  }
});
