// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: the event before its blob; an answer before the sync; a key without its events; half a command that opens.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { describe, test } from "node:test";
import { projectPaths } from "@keraia/kernel/project";
import type { ServerProcess } from "../support/process.ts";
import { ledgerOf } from "../support/project.ts";
import { type ClaimProject, decision, eventsOf, headOf, projectWithClaim } from "../commands/support.ts";
import type { Fault } from "./modules.ts";
import { PATIENT, assertBlobs, assertReplay, blobsIn, inChild, recover, lockFile } from "./support.ts";

const message = ({ session }: ClaimProject) => ({ params: { session }, body: { text: "Please go on. ".repeat(200), mode: "queue" as const } });

/** Runs the command until the process dies, and says what the clients had seen by then. */
async function doomed(server: ServerProcess, project: ClaimProject, key: string): Promise<{ answered: boolean; seen: string[] }> {
  const stream = await server.client.stream(headOf(project.root));
  await stream.until("caught_up");
  const answer = await server.client.call("sendInput", { ...message(project), key }).then((answer) => answer.ok(), () => undefined);
  if (answer) {
    // The frames come over another connection, and nothing is promised about who is first.
    while (stream.ledger.length < 2) assert.ok(await stream.next());
    server.signal("SIGKILL");
  }
  assert.deepEqual(await server.exited, { code: null, signal: "SIGKILL" });
  while (await stream.next().catch(() => undefined));
  return { answered: answer !== undefined, seen: stream.ledger.map(({ data }) => data.id) };
}

const storedFiles = (root: string) => readdirSync(projectPaths(root).blobs, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map(({ name }) => name);
const assertedBlobs = (root: string) => new Set(blobsIn(ledgerOf(root)).map(({ sha256 }) => sha256.slice("sha256:00".length)));

const STORE = ["command.validated", "sync.file"];
/** `orphans` are the files in the store that no event names: temporary ones and blobs. */
const STEPS: [name: string, at: Fault["at"], recorded: boolean, orphans?: [temporary: number, blobs: number]][] = [
  ["the request was checked", ["command.validated"], false],
  ["the blob was written under a temporary name", STORE, false, [1, 0]],
  ["the blob was renamed", [...STORE, "sync.folder"], false, [0, 1]],
  ["the folder of the blob was synced", [...STORE, "synced.folder", "commit.enter"], false, [0, 1]],
  ["all lines were written", ["append.before", "sync.before"], true],
  ["the lines were synced", ["append.before", "sync.after"], true],
  ["the projections can see them", ["publish.before"], true],
  ["the frames were queued", ["publish.after"], true],
  ["the answer was ready", ["respond.before"], true],
  ["the answer had arrived", undefined, true],
];

describe("WRITER-01 SIGKILL at every step of a command", () => {
  for (const [name, at, recorded, orphans = [0, 0]] of STEPS) {
    test(`WRITER-01 ${name}: the ledger alone decides, and the key leads to one command`, PATIENT, async () => {
      const project = projectWithClaim();
      const { root } = project;
      const key = randomUUID();
      const before = await inChild(root, at && { at });
      const known = ledgerOf(root).length;
      const seen = headOf(root);
      const blobs = storedFiles(root);
      const outcome = await doomed(before, project, key);
      const added = storedFiles(root).filter((file) => !blobs.includes(file) && !assertedBlobs(root).has(file));
      assert.deepEqual([added.filter((file) => file.startsWith(".tmp-")).length, added.filter((file) => !file.startsWith(".tmp-")).length], orphans);

      const after = await inChild(root);
      const events = eventsOf(root, key);
      assert.deepEqual(events.map(({ type }) => type), recorded ? ["input.received", "session.resumed"] : []);
      assertBlobs(root, ledgerOf(root), name);
      assert.equal(outcome.answered, at === undefined);
      const ids = new Set(ledgerOf(root).map(({ id }) => id));
      assert.ok(outcome.seen.every((id) => ids.has(id)), "a frame showed an event that is gone");
      if (outcome.answered) assert.equal(outcome.seen.length, 2);

      const repeated = await after.client.call("sendInput", { ...message(project), key, seen });
      assert.equal(repeated.headers.get("idempotency-replayed"), recorded ? "true" : null);
      assert.equal(repeated.ok().input, eventsOf(root, key)[0]!.id);
      assert.equal(eventsOf(root, key).length, 2);
      assert.deepEqual(ledgerOf(root).slice(known).map(({ type }) => type).toSorted(), ["input.received", "ledger.lock_recovered", "session.resumed"]);
      await assertReplay(root, after);
    });
  }

  test("WRITER-01 half of the bytes were written: the start says so, and after the recovery the key is new", PATIENT, async () => {
    const project = projectWithClaim();
    const { root } = project;
    const key = randomUUID();
    const server = await inChild(root, { at: ["append.partial"] });
    const seen = headOf(root);
    const outcome = await doomed(server, project, key);
    assert.deepEqual(outcome, { answered: false, seen: [] });

    const refused = await inChild(root);
    assert.equal(refused.line?.ok === false && refused.line.error.code, "ledger_torn");
    assert.ok(existsSync(lockFile(root)), "the evidence of the dead process stays");
    recover(root);
    const after = await inChild(root);
    assert.equal(eventsOf(root, key).length, 0);
    const repeated = await after.client.call("sendInput", { ...message(project), key, seen });
    assert.deepEqual([repeated.ok().changed, repeated.headers.get("idempotency-replayed"), eventsOf(root, key).length], [true, null, 2]);
  });

  test("WRITER-01 a decision of a person is there once after a kill before the sync and after it", PATIENT, async () => {
    for (const step of ["sync.before", "sync.after"]) {
      const project = projectWithClaim();
      const { root } = project;
      const reject = { body: decision("reject", project, 1), key: randomUUID() };
      const server = await inChild(root, { at: ["append.before", step] });
      const seen = headOf(root);
      await assert.rejects(server.client.call("recordDecisions", reject));
      await server.exited;
      const after = await inChild(root);
      const answer = await after.client.call("recordDecisions", { ...reject, seen });
      assert.equal(answer.headers.get("idempotency-replayed"), "true", step);
      assert.deepEqual(answer.ok().results.map(({ event }) => event), eventsOf(root, reject.key).map(({ id }) => id));
      assert.equal(ledgerOf(root).filter(({ type }) => type === "human.decided").length, 1);
    }
  });
});
