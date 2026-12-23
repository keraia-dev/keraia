// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: only the descriptor is looked at; no second look after the sync; any fault of the kernel is `write_failed`.

import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { WATCH_MS } from "../../src/life/index.ts";
import { LIMITS } from "../../src/limits.ts";
import { createStart } from "../../src/start/index.ts";
import { headOf } from "../commands/support.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { startProcess } from "../support/process.ts";
import { startTestServer } from "../support/server.ts";
import { PATIENT, bytesOf, eventsFile, headFile, lockFile, reasonsOf } from "./support.ts";

const add = (name: string) => ({ body: { add: [name] } });

/** The file is replaced as `git checkout`, a sync tool and most editors do it: a new one is renamed over it. */
function replace(path: string, bytes: Uint8Array): void {
  writeFileSync(`${path}.new`, bytes);
  renameSync(`${path}.new`, path);
}

interface Older { readonly events: Buffer; readonly head: Buffer }
const INTRUSIONS: Record<string, { readonly reason: string; intrude(root: string, older: Older): void }> = {
  "the same ledger in a new file": { reason: "ledger_replaced", intrude: (root) => { copyFileSync(eventsFile(root), `${eventsFile(root)}.copy`); renameSync(`${eventsFile(root)}.copy`, eventsFile(root)); } },
  "an older ledger": { reason: "ledger_replaced", intrude: (root, { events }) => replace(eventsFile(root), events) },
  "an older ledger with its head": { reason: "ledger_replaced", intrude: (root, { events, head }) => { replace(eventsFile(root), events); replace(headFile(root), head); } },
  "a line appended to it": { reason: "ledger_replaced", intrude: (root) => appendFileSync(eventsFile(root), "{}\n") },
  "its last line cut off": { reason: "ledger_replaced", intrude: (root) => truncateSync(eventsFile(root), bytesOf(root).lastIndexOf(10, -2) + 1) },
  "its lock deleted": { reason: "lock_lost", intrude: (root) => rmSync(lockFile(root)) },
};

describe("WRITER-10 ledger or lock replaced or edited under a running server", () => {
  for (const [name, { reason, intrude }] of Object.entries(INTRUSIONS)) {
    test(`WRITER-10 ${name}: the next command is refused, and what is there now stays as it is`, PATIENT, async () => {
      const root = newProject();
      const older = { events: bytesOf(root), head: readFileSync(headFile(root)) };
      const { client, records } = await startTestServer({ root });
      (await client.call("changeGlossary", add("A"))).ok();
      const { head } = records.history;
      const stream = await client.stream(headOf(root));
      await stream.until("status");
      intrude(root, older);
      const [events, headBytes, inode] = [bytesOf(root), readFileSync(headFile(root)), statSync(eventsFile(root)).ino];

      (await client.call("changeGlossary", add("B"))).refused("read_only");
      (await client.call("changeGlossary", add("C"))).refused("read_only");
      const { status } = (await client.call("getHealth")).ok();
      assert.deepEqual([status.state, status.reason], ["read_only", reason]);
      assert.equal((await stream.until("status", ({ data }) => data.state === "read_only")).data.reason, reason);
      assert.deepEqual(stream.ledger, []);
      assert.deepEqual(records.history.head, head);
      assert.deepEqual([bytesOf(root), readFileSync(headFile(root)), statSync(eventsFile(root)).ino], [events, headBytes, inode], "a repair or a merge");
    });

    if (reason === "ledger_replaced" && !name.includes("line")) {
      test(`WRITER-10 ${name}: the server finds out within 5 s without a command`, PATIENT, async () => {
        const root = newProject();
        const older = { events: bytesOf(root), head: readFileSync(headFile(root)) };
        const server = await startTestServer({ root });
        const reasons = reasonsOf(server);
        intrude(root, older);
        server.seams.clock.advance(WATCH_MS);
        assert.deepEqual(reasons, [reason]);
      });
    }

    if (reason === "lock_lost" || name === "the same ledger in a new file") {
      test(`WRITER-10 ${name} while a command is written: nobody gets a success for it`, PATIENT, async () => {
        const root = newProject();
        const older = { events: bytesOf(root), head: readFileSync(headFile(root)) };
        const { client, seams } = await startTestServer({ root });
        const stream = await client.stream(headOf(root));
        await stream.until("status");
        seams.steps.at("sync.after", () => { intrude(root, older); });
        (await client.call("changeGlossary", add("A"))).refused("outcome_unknown");
        const { status } = (await client.call("getHealth")).ok();
        assert.deepEqual([status.state, status.reason], ["read_only", reason]);
        await stream.until("status", ({ data }) => data.state === "read_only");
        assert.deepEqual(stream.ledger, []);
      });
    }
  }

  test("WRITER-10 somebody deletes the lock and starts a second server: only that one writes", PATIENT, async () => {
    const root = newProject();
    const first = await startTestServer({ root });
    rmSync(lockFile(root));
    const second = await startProcess(root);
    const { client } = second;
    (await client.call("changeGlossary", add("B"))).ok();
    const [bytes, lock] = [bytesOf(root), readFileSync(lockFile(root))];
    assert.throws(() => first.records.writer.commit((tx) => tx.append({ type: "glossary.updated", actor: { kind: "kernel", version: "0" }, data: { added: ["A"], removed: [] } })), { code: "read_only" });
    assert.equal(first.life.status.reason, "lock_lost");
    await first.stop();
    assert.deepEqual([bytesOf(root), readFileSync(lockFile(root))], [bytes, lock], "the first one gave back a lock that was not its own");
    (await client.call("changeGlossary", add("C"))).ok();
  });

  test("WRITER-10 without a command the first server finds out within 5 s, and leaves socket, server.json and what is remembered to the second", PATIENT, async () => {
    const root = newProject();
    const first = await startTestServer({ root });
    const reasons = reasonsOf(first);
    (await first.client.call("changeGlossary", add("A"))).ok();
    rmSync(lockFile(root));
    const second = await startProcess(root);
    const places = () => ["server.sock", "server.json"].map((name) => statSync(join(root, ".keraia/run", name)).ino);
    const before = places();
    first.seams.clock.advance(WATCH_MS);
    for (let turns = 0; turns < 3; turns++) await first.seams.clock.turn();
    assert.deepEqual([reasons, places()], [["lock_lost"], before]);
    await first.stop();
    assert.deepEqual(places(), before);
    // As far as this machine knows, the second one still has the ledger open. It dies with an event nobody has noted yet.
    (await second.client.call("changeGlossary", add("B"))).ok();
    second.signal("SIGKILL");
    await second.exited;
    const { received } = createStart({ sync: { sync() {}, durability: "device" }, limits: LIMITS }).inspect(root);
    assert.equal(received, undefined);
  });

  test("WRITER-10 a server without its lock goes on reading as long as somebody can reach it, and ends when its place has a new owner", PATIENT, async () => {
    const root = newProject();
    const first = await startTestServer({ root });
    const stream = await first.client.stream("start");
    await stream.until("caught_up");
    rmSync(lockFile(root));
    const watched = async () => { first.seams.clock.advance(WATCH_MS); for (let turns = 0; turns < 3; turns++) await first.seams.clock.turn(); };
    for (let looks = 0; looks < 3; looks++) await watched();
    const { status } = (await first.client.call("getHealth")).ok();
    assert.deepEqual([status.state, status.reason], ["read_only", "lock_lost"]);

    const second = await startProcess(root);
    await watched();
    const rest = await stream.rest();
    assert.equal(rest.at(-1)?.event, "bye");
    assert.ok(rest.some(({ event, data }) => event === "status" && (data as { reason?: string }).reason === "lock_lost"), "its clients know why");
    assert.equal(first.life.status.state, "stopping");
    (await second.client.call("changeGlossary", add("A"))).ok();
  });

  test("WRITER-10 a byte changed in an old event never reaches a client, and the next start finds it", PATIENT, async () => {
    const root = newProject();
    const first = await startTestServer({ root });
    for (const name of ["original", "B", "C"]) (await first.client.call("changeGlossary", add(name))).ok();
    const events = ledgerOf(root);
    const bytes = bytesOf(root);
    const at = bytes.indexOf("original");
    bytes.write("0riginal", at);
    writeFileSync(eventsFile(root), bytes);
    const stream = await first.client.stream("start");
    await stream.until("caught_up");
    const shown = JSON.stringify(stream.ledger);
    assert.deepEqual(stream.ledger.map(({ data }) => data.id), events.map(({ id }) => id));
    assert.ok(shown.includes("original") && !shown.includes("0riginal"));
    await first.stop();
    const next = await startProcess(root);
    const line = bytes.subarray(0, at).toString().split("\n").length - 1;
    assert.ok(next.line?.ok === false);
    assert.deepEqual([next.line.error.code, next.line.error.details["line"]], ["ledger_corrupt", line]);
  });
});
