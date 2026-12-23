// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: no look at the place after the sync; no look before the write; a start that makes a ledger where none is.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { describe, test } from "node:test";
import { initProject, projectPaths } from "@keraia/kernel/project";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { NewEvent } from "@keraia/schema";
import { eventsOf, headOf } from "../commands/support.ts";
import { WATCH_MS } from "../../src/life/index.ts";
import { systemSync } from "../../src/writer/sync.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { startProcess } from "../support/process.ts";
import { type TestSeams, testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";
import { PATIENT, eventsFile, inChild, lockFile, reasonsOf, withCore } from "./support.ts";
import { withVolume } from "./volume.ts";

const LOSSES: Record<string, (root: string) => void> = {
  "the folder is deleted": (root) => rmSync(root, { recursive: true }),
  "git clean removes .keraia": (root) => rmSync(projectPaths(root).internal, { recursive: true }),
  "the ledger file is deleted": (root) => rmSync(eventsFile(root)),
};
/** For a small volume. */
const limits = { diskLowBytes: 0, diskFullBytes: 0 };
/** The disk of such a server is real, also when it syncs. */
const realSync = (seams = testSeams()): TestSeams => ({ ...seams, sync: Object.assign(Object.create(seams.sync), { sync: systemSync().sync }) });
const add = (name: string): NewEvent => ({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: [name], removed: [] } });

describe("WRITER-12 folder deleted, volume gone", () => {
  for (const [name, lose] of Object.entries(LOSSES)) {
    for (const when of ["before the command", "between the write and the sync", "between the sync and the answer"] as const) {
      test(`WRITER-12 ${name} ${when}: no success, and nothing is made again`, PATIENT, async () => {
        const root = newProject();
        const server = await withCore({ root });
        const { core, records, seams, client, stop } = server;
        const reasons = reasonsOf(server);
        const stream = await client.stream(headOf(root));
        await stream.until("status");
        const head = records.history.head;
        if (when === "before the command") lose(root);
        else seams.steps.at(when === "between the write and the sync" ? "sync.before" : "sync.after", () => { lose(root); });
        // Not over the socket, which is gone as well.
        await assert.rejects(core.journal.record((tx) => tx.append(add("A"))), { code: when === "before the command" ? "read_only" : "outcome_unknown" });
        await assert.rejects(core.journal.record((tx) => tx.append(add("B"))), { code: "read_only" });
        await assert.rejects(core.blobs.store("late", { class: "chat" }), { code: "read_only" });
        assert.deepEqual(reasons, ["project_gone"]);
        assert.deepEqual(records.history.head, head);
        assert.equal((await stream.until("status", ({ data }) => data.state === "read_only")).data.reason, "project_gone");
        assert.deepEqual(stream.ledger, []);
        assert.equal((await stream.rest()).at(-1)?.event, "bye");
        await stop();
        assert.equal(existsSync(eventsFile(root)), false);
        assert.equal(existsSync(projectPaths(root).blobs), name === "the ledger file is deleted");
      });
    }
  }

  test("WRITER-12 without a command the server finds out within 5 s, and a later start says that there is no ledger", PATIENT, async () => {
    const root = newProject();
    const server = await startTestServer({ root });
    const { seams, stop } = server;
    const reasons = reasonsOf(server);
    rmSync(eventsFile(root));
    seams.clock.advance(WATCH_MS);
    assert.deepEqual(reasons, ["project_gone"]);
    await stop();
    const next = await startProcess(root);
    assert.equal(next.line?.ok === false && next.line.error.code, "ledger_missing");
    assert.equal(existsSync(eventsFile(root)), false, "only init makes a ledger");
  });

  test("WRITER-12 a volume that is taken away: the server ends without a lie, and everything acknowledged is on the volume", { skip: process.platform !== "darwin", ...PATIENT }, () => withVolume({}, async ({ mount, detach, attach }) => {
    initProject(mount, { name: "removable" });
    const first = await withCore({ root: mount, limits, seams: realSync() });
    const reasons = reasonsOf(first);
    const stream = await first.client.stream(headOf(mount));
    const key = randomUUID();
    (await first.client.call("changeGlossary", { body: { add: ["acknowledged"] }, key })).ok();
    const events = ledgerOf(mount);
    detach();
    await assert.rejects(first.core.journal.record((tx) => tx.append(add("late"))), { code: "read_only" });
    await assert.rejects(first.core.blobs.store("late", { class: "chat" }), { code: "read_only" });
    assert.deepEqual(reasons, ["project_gone"], "and not lock_lost, which the kernel would say");
    assert.equal((await stream.until("status", ({ data }) => data.state === "read_only")).data.reason, "project_gone");
    await first.stop();
    assert.deepEqual(readdirSync(mount), [], "something was written into the empty mount point");

    attach();
    assert.deepEqual(ledgerOf(mount), events);
    // The server could not give its lock back, and here the process that the lock names is still alive.
    rmSync(lockFile(mount), { force: true });
    const next = await inChild(mount, { limits });
    assert.equal(eventsOf(mount, key).length, 1);
    (await next.client.call("changeGlossary", { body: { add: ["again"] } })).ok();
    next.signal("SIGTERM");
    assert.deepEqual(await next.exited, { code: 0, signal: null });
  }));

  test("WRITER-12 a volume that is taken away in the middle of a write: the outcome is unknown", { skip: process.platform !== "darwin", ...PATIENT }, () => withVolume({}, async ({ mount, detach, attach }) => {
    initProject(mount, { name: "removable" });
    const seams = realSync();
    const server = await withCore({ root: mount, limits, seams });
    const { core, stop } = server;
    const reasons = reasonsOf(server);
    const events = ledgerOf(mount);
    seams.steps.at("sync.before", () => { detach(); });
    await assert.rejects(core.journal.record((tx) => tx.append(add("late"))), { code: "outcome_unknown" });
    assert.deepEqual(reasons, ["project_gone"]);
    await stop();
    assert.deepEqual(readdirSync(mount), []);
    attach();
    assert.deepEqual(ledgerOf(mount).slice(0, events.length), events);
  }));
});
