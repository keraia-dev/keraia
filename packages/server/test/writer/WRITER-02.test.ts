// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: publish or answer before the sync; push the events before the sync; keep `ready` after the head failed.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { NewEvent } from "@keraia/schema";
import { eventually } from "../life/support.ts";
import { eventsOf, headOf } from "../commands/support.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { startProcess } from "../support/process.ts";
import { startTestServer } from "../support/server.ts";
import { testSeams } from "../support/seams.ts";
import { PATIENT, assertReplay, inChild, scratch, withCore } from "./support.ts";

const add = { body: { add: ["GPT-4"] } };
/** Real time in which a server that had something to say would have said it. The other process may be slow, but it is blocked. */
const A_WHILE_MS = 300;
const silent = async (promises: readonly Promise<unknown>[]): Promise<boolean> => {
  const time = new Promise<"nothing">((resolve) => { setTimeout(() => resolve("nothing"), A_WHILE_MS); });
  return await Promise.race([time, ...promises.map((promise) => promise.then(() => "something", () => "something"))]) === "nothing";
};

describe("WRITER-02 nothing is visible before the sync, also when it is slow", () => {
  for (const end of ["returns", "never returns"]) {
    test(`WRITER-02 while the sync runs no byte about the event leaves the server; the sync ${end}`, PATIENT, async () => {
      const root = newProject();
      const release = join(scratch(), "release");
      const server = await inChild(root, { at: ["append.before", "sync.before"], until: release });
      const [first, second] = [server.client, server.client];
      const stream = await first.stream(headOf(root));
      await stream.until("status");
      const known = ledgerOf(root).length;
      const command = { ...add, key: randomUUID(), seen: headOf(root) };
      const answer = first.call("changeGlossary", command);
      await eventually("the sync has begun", () => existsSync(`${release}.reached`));
      assert.equal(ledgerOf(root).length, known + 1, "the line is in the file by now");

      const frame = stream.next();
      const polled = [second.call("getHealth"), second.call("getCommand", { params: { key: command.key } })];
      assert.ok(await silent([answer, frame, ...polled]));
      const other = await startProcess(root);
      assert.equal(other.line?.ok === false && other.line.error.code, "locked", "a silent server is not a dead one");
      assert.ok(await silent([answer, frame, ...polled]));

      if (end === "returns") {
        writeFileSync(release, "");
        assert.equal((await answer).ok().changed, true);
        const event = await frame;
        assert.ok(event?.event === "ledger" && event.data.id === eventsOf(root, command.key)[0]!.id);
        await Promise.all(polled);
        return;
      }
      for (const promise of [answer, frame, ...polled]) promise.catch(() => {});
      server.signal("SIGKILL");
      await server.exited;
      const next = await inChild(root);
      assert.equal((await next.client.call("changeGlossary", command)).headers.get("idempotency-replayed"), "true");
      assert.equal(eventsOf(root, command.key).length, 1);
      await assertReplay(root, next);
    });
  }

  test("WRITER-02 over 1,000 commands the sync of an event ends before any reader sees it", PATIENT, async () => {
    const seams = testSeams();
    const { core, records, client } = await withCore({ seams });
    const stream = await client.stream("start");
    await stream.until("status");
    /** The last event that a finished sync covers. */
    let durable = records.history.head.seq;
    let written = durable;
    const { sync } = seams;
    const real = sync.sync;
    Object.assign(sync, {
      sync() {
        assert.equal(records.history.head.seq, durable, "a reader sees an event whose sync has not returned");
        real();
        durable = written;
      },
    });
    let published = durable;
    records.writer.onDurable(({ events, state }) => {
      assert.equal(durable, events.at(-1)!.seq, "published before the sync had returned");
      assert.equal(state.head.seq, durable);
      published = durable;
    });
    const term = (name: string): NewEvent => ({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: [name], removed: [] } });
    for (let count = 0; count < 1_000; count++) {
      const size = 1 + (count * 7919) % 4;
      written += size;
      const { events } = await core.journal.record((tx) => tx.append(...Array.from({ length: size }, (_, index) => term(`T${count}-${index}`))));
      assert.deepEqual([events.length, published], [size, written]);
      if (count % 100 === 99) await stream.until("ledger", ({ data }) => data.seq === written);
    }
    assert.ok(written > 2_000);
  });

  test("WRITER-02 if only the head cannot be updated, the outcome is unknown and the events are there after the restart", PATIENT, async () => {
    const root = newProject();
    const seams = testSeams();
    let armed = false;
    const io = { ...seams.io!, head: () => { if (armed) throw Object.assign(new Error("injected"), { code: "EIO" }); } };
    const { client, stop } = await startTestServer({ root, seams: { ...seams, io } });
    armed = true;
    const stream = await client.stream(headOf(root));
    await stream.until("status");
    const command = { ...add, key: randomUUID(), seen: headOf(root) };
    (await client.call("changeGlossary", command)).refused("outcome_unknown");
    assert.deepEqual(await stream.next().then((frame) => frame?.event === "status" && [frame.data.state, frame.data.reason]), ["read_only", "write_failed"]);
    (await client.call("changeGlossary", { ...add, seen: command.seen })).refused("read_only");
    await stop();
    assert.equal(eventsOf(root, command.key).length, 1);
    const next = await startTestServer({ root });
    assert.equal((await next.client.call("changeGlossary", command)).headers.get("idempotency-replayed"), "true");
    await assertReplay(root, next);
  });
});
