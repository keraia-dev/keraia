// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: the opening only syncs; it writes the head before the sync; it goes on after a failed write.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { Ledger, type LedgerIo } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import { eventsOf, headOf, projectWithClaim } from "../commands/support.ts";
import { ledgerOf } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";
import { FakeDisk, diskSeams, materialize } from "./disk.ts";
import { PATIENT, assertBlobs, bytesOf, headFile, inChild, scratch, withCore } from "./support.ts";

/** The project as it is after a power cut now. */
function afterPowerCut(root: string, disk: FakeDisk): string {
  const copy = join(scratch(), "p");
  cpSync(root, copy, { recursive: true, filter: (path) => !path.includes(".keraia") });
  materialize(disk.platter, projectPaths(copy).internal);
  return copy;
}
const message = { text: "Please go on. ".repeat(100), mode: "queue" as const };

describe("WRITER-04 lines that were written but never synced are loaded", () => {
  test("WRITER-04 after a failed sync, no event that a client of the next server has seen is lost in a power cut", PATIENT, async () => {
    const project = projectWithClaim();
    const { root } = project;
    const disk = new FakeDisk(projectPaths(root).internal);
    const first = await withCore({ root, seams: diskSeams(disk, "first") });
    const key = randomUUID();
    const seen = headOf(root);
    const call = { params: { session: project.session }, body: message, key, seen };
    // The blob and its folders come first, so the sync of the lines is the one that fails.
    first.seams.steps.at("sync.before", () => { disk.failNext(); });
    (await first.client.call("sendInput", call)).refused("outcome_unknown");
    await first.stop();
    const written = eventsOf(root, key);
    assert.equal(written.length, 2, "the page cache still has the lines");
    assert.ok(!ledgerOf(afterPowerCut(root, disk)).some(({ command }) => command?.key === key), "the drive does not");

    const second = await withCore({ root, seams: diskSeams(disk, "second") });
    const answer = await second.client.call("sendInput", call);
    assert.equal(answer.headers.get("idempotency-replayed"), "true");
    const stream = await second.client.stream();
    await stream.until("caught_up");
    const shown = stream.ledger.map(({ data }) => data.id);
    assert.ok(written.every(({ id }) => shown.includes(id)));

    const copy = afterPowerCut(root, disk);
    assert.deepEqual(ledgerOf(copy).map(({ id }) => id), shown, "a client has seen what the drive does not have");
    assertBlobs(copy, Ledger.read(projectPaths(copy).ledger), "after the power cut");
  });

  test("WRITER-04 after a kill between write and sync the next server writes the lines once more, then the head", PATIENT, async () => {
    const project = projectWithClaim();
    const { root } = project;
    const server = await inChild(root, { at: ["append.before", "sync.before"] });
    const key = randomUUID();
    await assert.rejects(server.client.call("sendInput", { params: { session: project.session }, body: message, key, seen: headOf(root) }));
    await server.exited;
    const bytes = bytesOf(root);
    const from = bytes.length - Buffer.byteLength(eventsOf(root, key).map((event) => `${JSON.stringify(event)}\n`).join(""));

    const seams = testSeams();
    const writes: [position: number, head: boolean][] = [];
    const io: LedgerIo = {
      write: (fd, written, position) => { writes.push([position, false]); seams.io!.write(fd, written, position); },
      head: (fd, written) => { writes.push([0, true]); seams.io!.write(fd, written, 0); },
    };
    await startTestServer({ root, seams: { ...seams, io } });
    assert.deepEqual(writes.slice(0, 2), [[from, false], [0, true]]);
    assert.deepEqual(bytesOf(root).subarray(0, bytes.length), bytes);
  });

  test("WRITER-04 if the lines cannot be made durable, the project does not open and the head stays", PATIENT, async () => {
    for (const failing of ["write", "sync"] as const) {
      const project = projectWithClaim();
      const { root } = project;
      const old = readFileSync(headFile(root));
      const first = await withCore({ root });
      (await first.client.call("sendInput", { params: { session: project.session }, body: message })).ok();
      await first.stop();
      const bytes = bytesOf(root);
      writeFileSync(headFile(root), old);

      const seams = testSeams("second");
      const io: LedgerIo = { ...seams.io!, write: () => { throw Object.assign(new Error("injected"), { code: "EIO" }); } };
      if (failing === "sync") seams.steps.at("start.load", () => { seams.sync.failNext(); });
      await assert.rejects(startTestServer({ root, seams: failing === "write" ? { ...seams, io } : seams }));
      assert.deepEqual([bytesOf(root), readFileSync(headFile(root))], [bytes, old], failing);
      await startTestServer({ root });
      assert.ok(!readFileSync(headFile(root)).equals(old));
    }
  });
});
