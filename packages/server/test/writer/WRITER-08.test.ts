// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: the writer goes on after a failed write; `decide` runs for a command that waited; the events of the failed
// command stay in the projections; a short write counts as success.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, fstatSync, readdirSync, truncateSync, writeSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { BlobStore, type LedgerIo } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import { eventsOf, headOf } from "../commands/support.ts";
import { newProject } from "../support/project.ts";
import { type TestSeams, testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";
import { PATIENT, assertReplay, bytesOf, eventsFile, projectWithClaims, recover, withCore } from "./support.ts";

const failure = (code: string) => Object.assign(new Error("injected"), { code });
type Mode = { readonly what: string; readonly reason: string; readonly left: "nothing" | "a part" | "everything"; readonly at: "write" | "sync" | "head"; readonly code: string };
const MODES: readonly Mode[] = [
  { what: "the write fails before its first byte", at: "write", code: "EIO", left: "nothing", reason: "write_failed" },
  { what: "the write stores a part and then meets the limit for files", at: "write", code: "EFBIG", left: "a part", reason: "write_failed" },
  { what: "the write stores a part and then the disk is full", at: "write", code: "ENOSPC", left: "a part", reason: "storage_full" },
  { what: "the sync fails", at: "sync", code: "EIO", left: "everything", reason: "write_failed" },
  { what: "the head cannot be updated", at: "head", code: "EIO", left: "everything", reason: "write_failed" },
];

describe("WRITER-08 writing or syncing fails", () => {
  for (const { what, reason, left, at, code } of MODES) {
    for (const nth of [1, 3]) {
      test(`WRITER-08 ${what}, for command ${nth}: nothing follows it, and the next start decides from the file`, PATIENT, async () => {
        const root = newProject();
        const seams = testSeams("first");
        let armed = false;
        const calls: string[] = [];
        const fails = (call: string) => {
          calls.push(call);
          return armed && call === at;
        };
        const io: LedgerIo = {
          write(fd, bytes, position) {
            const failing = fails("write");
            const length = !failing ? bytes.length : left === "a part" ? bytes.length >> 1 : 0;
            for (let done = 0; done < length;) done += writeSync(fd, bytes, done, length - done, position + done);
            if (failing) throw failure(code);
          },
          head(fd, bytes) {
            if (fails("head")) throw failure(code);
            writeSync(fd, bytes, 0, bytes.length, 0);
          },
        };
        const { client, records, stop } = await startTestServer({ root, seams: { ...seams, io } });
        const add = (name: string) => ({ body: { add: [name] }, key: randomUUID() });
        for (let count = 1; count < nth; count++) (await client.call("changeGlossary", add(`T${count}`))).ok();
        const [before, seen] = [bytesOf(root), headOf(root)];
        const head = records.history.head;
        const stream = await client.stream(seen);
        await stream.until("status");

        // B has passed every check that needs no state, and removes the term that A adds.
        const waiting = seams.steps.hold("command.validated");
        const b = client.call("changeGlossary", { body: { remove: ["GPT-4"] }, seen });
        await waiting.reached;
        armed = true;
        if (at === "sync") seams.steps.at("sync.before", () => { calls.push("sync"); seams.sync.failNext(failure(code)); });
        const a = { ...add("GPT-4"), seen };
        (await client.call("changeGlossary", a)).refused("outcome_unknown");
        const [after, done, syncs, decided] = [bytesOf(root), [...calls], seams.sync.count, seams.steps.passed.filter((step) => step === "append.before").length];
        assert.equal(after.length - before.length > 0, left !== "nothing");

        waiting.release();
        (await b).refused("read_only");
        (await client.call("changeGlossary", { ...add("C"), seen })).refused("read_only");
        // The writer itself refuses as well, whoever asks, and does not look at a state that may be wrong.
        assert.throws(() => records.writer.commit(() => assert.fail("decide has run")), { code: "read_only" });
        assert.deepEqual([bytesOf(root), calls, seams.sync.count], [after, done, syncs], "something touched the disk after the failure");
        assert.equal(seams.steps.passed.filter((step) => step === "append.before").length, decided);
        assert.deepEqual(records.history.head, head);
        const { status, ledger } = (await client.call("getHealth")).ok();
        assert.deepEqual([status.state, status.reason, ledger!.events, ledger!.bytes], ["read_only", reason, head.seq + 1, before.length], "health counts what is not recorded");
        assert.equal((await stream.until("status", ({ data }) => data.state === "read_only")).data.reason, reason);
        assert.deepEqual(stream.ledger, []);
        await stop();
        assert.deepEqual(bytesOf(root), after, "the stop has repaired something");

        if (left === "a part") recover(root);
        const next = await startTestServer({ root });
        const repeated = await next.client.call("changeGlossary", a);
        assert.equal(repeated.headers.get("idempotency-replayed"), left === "everything" ? "true" : null);
        repeated.ok();
        assert.equal(eventsOf(root, a.key).length, 1);
        await assertReplay(root, next);
      });
    }
  }

  test("WRITER-08 if a power cut takes what the failed sync did not bring to the drive, the key counts as new", PATIENT, async () => {
    const root = newProject();
    const { client, seams, stop } = await startTestServer({ root });
    const [size, seen] = [bytesOf(root).length, headOf(root)];
    const a = { body: { add: ["GPT-4"] }, key: randomUUID(), seen };
    seams.steps.at("sync.before", () => { seams.sync.failNext(); });
    (await client.call("changeGlossary", a)).refused("outcome_unknown");
    await stop();
    truncateSync(eventsFile(root), size);
    const next = await startTestServer({ root });
    assert.equal((await next.client.call("changeGlossary", a)).headers.get("idempotency-replayed"), null);
    assert.equal(eventsOf(root, a.key).length, 1);
  });

  const foldersOf = (root: string) => [projectPaths(root).blobs, ...readdirSync(projectPaths(root).blobs, { recursive: true, withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ parentPath, name }) => join(parentPath, name))];
  /** As if the volume took nothing more, for as long as the test runs `use`. */
  const closed = async (root: string, use: (close: () => void) => Promise<void>) => {
    try {
      await use(() => { for (const folder of foldersOf(root)) chmodSync(folder, 0o500); });
    } finally {
      for (const folder of foldersOf(root)) chmodSync(folder, 0o700);
    }
  };
  const FAULTS: Record<string, (server: Awaited<ReturnType<typeof withCore>>, close: () => void) => void> = {
    "the sync of a folder fails": ({ seams }) => { seams.sync.failNext(); },
    "the sync of a file fails": ({ seams }) => { failFileSync(seams, () => {}); },
    // What Linux does with a volume after such an error. The file that is left cannot be removed.
    "the sync of a file fails and the volume is read-only from then on": ({ seams }, close) => { failFileSync(seams, close); },
    "the folder cannot be written any more": (_, close) => { close(); },
  };
  function failFileSync(seams: TestSeams, then: () => void): void {
    const { sync } = seams.sync;
    let failed = false;
    Object.assign(seams.sync, {
      sync(fd: number) {
        if (failed || !fstatSync(fd).isFile()) return (sync as (fd: number) => void)(fd);
        failed = true;
        then();
        throw failure("EIO");
      },
    });
  }
  for (const [what, make] of Object.entries(FAULTS)) {
    test(`WRITER-08 ${what} while a blob is stored: the writer ends as well, before anything is appended`, PATIENT, async () => {
      const { root, session } = projectWithClaims(1);
      const server = await withCore({ root });
      const { client, seams } = server;
      const before = bytesOf(root);
      const message = { params: { session }, body: { text: "Go on.", mode: "queue" as const } };
      await closed(root, async (close) => {
        seams.steps.at("command.validated", () => { make(server, close); });
        (await client.call("sendInput", message)).refused("read_only");
        (await client.call("sendInput", message)).refused("read_only");
      });
      const { status } = (await client.call("getHealth")).ok();
      assert.deepEqual([status.state, status.reason], ["read_only", "write_failed"]);
      assert.deepEqual(bytesOf(root), before);
    });
  }

  test("WRITER-08 a file that nobody can read, and a lack of descriptors, are faults of one command: the writer goes on", PATIENT, async () => {
    const { root, session } = projectWithClaims(1);
    const { client, core } = await withCore({ root });
    const blob = await core.blobs.store("private", { class: "chat" });
    const path = new BlobStore(projectPaths(root).blobs).path(blob.sha256);
    chmodSync(path, 0o000);
    await assert.rejects(core.journal.record((tx) => { tx.kernel.blobs.get(blob); }), { code: "EACCES" });
    chmodSync(path, 0o600);
    const message = { params: { session }, body: { text: "Go on.", mode: "queue" as const } };
    const { put } = BlobStore.prototype;
    BlobStore.prototype.put = () => { throw Object.assign(failure("EMFILE"), { syscall: "open" }); };
    try {
      const before = bytesOf(root);
      (await client.call("sendInput", message)).refused("overloaded");
      assert.deepEqual(bytesOf(root), before, "so the answer may say that this attempt did nothing");
    } finally {
      BlobStore.prototype.put = put;
    }
    (await client.call("sendInput", message)).ok();
  });
});
