// SPDX-License-Identifier: AGPL-3.0-only

// Mutation: no look at the place before a commit or before a blob. What happens without a command is in LIFE-08.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { initProject } from "@keraia/kernel/project";
import { eventsOf, headOf } from "../commands/support.ts";
import { TestClient } from "../support/client.ts";
import { ledgerOf } from "../support/project.ts";
import { PATIENT, assertBlobs, assertReplay, bytesOf, inChild, projectWithClaims, reasonsOf, rejectAll, scratch, socketAt, withCore } from "./support.ts";

const filesIn = (root: string) => readdirSync(root, { recursive: true, encoding: "utf8" }).filter((path) => !path.includes("/run")).toSorted();

describe("WRITER-11 the project folder is moved or renamed", () => {
  for (const before of ["a commit", "a blob"] as const) {
    test(`WRITER-11 moved before ${before}: nothing is written at either place, and the server says why it ends`, PATIENT, async () => {
      const project = projectWithClaims(1);
      const { root, session } = project;
      const server = await withCore({ root });
      const stream = await server.client.stream(headOf(root));
      await stream.until("status");
      const message = { params: { session }, body: { text: "Go on.", mode: "queue" as const } };
      (await server.client.call("sendInput", message)).ok();

      const moved = join(scratch(), "q");
      const [bytes, blobs] = [bytesOf(root), filesIn(join(root, ".keraia/blobs"))];
      renameSync(root, moved);
      // The socket still works after the move. That is why nobody would notice without the look at the path.
      const client = new TestClient(socketAt(moved, server.socket), headOf(moved));
      const answer = before === "a blob" ? await client.call("sendInput", message) : await client.call("recordDecisions", { body: rejectAll(project) });
      answer.refused("read_only");
      assert.deepEqual([bytesOf(moved), filesIn(join(moved, ".keraia/blobs"))], [bytes, blobs]);
      assert.equal((await stream.until("status", ({ data }) => data.state === "read_only")).data.reason, "project_moved");
      assert.equal((await stream.rest()).at(-1)?.event, "bye");
      await server.stop();
      assert.equal(existsSync(root), false, "a folder was made again at the old place");
    });
  }

  test("WRITER-11 moved in the middle of a command: the outcome is unknown, and the events are where the folder is", PATIENT, async () => {
    const project = projectWithClaims(1);
    const { root } = project;
    const server = await withCore({ root });
    const { client, seams, stop } = server;
    const reasons = reasonsOf(server);
    const moved = join(scratch(), "q");
    const key = randomUUID();
    seams.steps.at("sync.before", () => { renameSync(root, moved); });
    (await client.call("recordDecisions", { body: rejectAll(project), key })).refused("outcome_unknown");
    assert.deepEqual(reasons, ["project_moved"]);
    await stop();
    assert.equal(existsSync(root), false);
    assert.equal(eventsOf(moved, key).length, 1);
  });

  test("WRITER-11 another project at the old path stays as it is", PATIENT, async () => {
    const { root } = projectWithClaims(1);
    const server = await withCore({ root });
    const { core, stop } = server;
    const reasons = reasonsOf(server);
    const moved = join(scratch(), "q");
    renameSync(root, moved);
    initProject(root, { name: "other" });
    const [files, bytes] = [filesIn(root), bytesOf(root)];
    await assert.rejects(core.blobs.store("late", { class: "chat" }), { code: "read_only" });
    await assert.rejects(core.journal.record((tx) => tx.append({ type: "glossary.updated", actor: { kind: "kernel", version: "0" }, data: { added: ["A"], removed: [] } })), { code: "read_only" });
    assert.deepEqual(reasons, ["project_moved"]);
    await stop();
    assert.deepEqual([filesIn(root), bytesOf(root)], [files, bytes]);
  });

  test("WRITER-11 a server process ends by itself, and the next start at the new place closes what it left", PATIENT, async () => {
    const project = projectWithClaims(1);
    const { root, session } = project;
    const server = await inChild(root);
    const { client } = server;
    const moved = join(scratch(), "q");
    renameSync(root, moved);
    const late = new TestClient(socketAt(moved, client.socket), headOf(moved));
    (await late.call("recordDecisions", { body: rejectAll(project) })).refused("read_only");
    assert.equal((await server.exited).signal, null);
    assert.equal(existsSync(root), false);
    const next = await inChild(moved);
    (await next.client.call("sendInput", { params: { session }, body: { text: "Go on.", mode: "queue" } })).ok();
    assertBlobs(moved, ledgerOf(moved), "at the new place");
    await assertReplay(moved, next);
  });
});
