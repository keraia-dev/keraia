// SPDX-License-Identifier: AGPL-3.0-only

// The seams (`test/support/steps.ts`) on the one command there is: each named step can be held, failed or made the last
// thing the process does.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { cursorOf } from "../../src/ports/index.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { startProcess } from "../support/process.ts";
import { startTestServer } from "../support/server.ts";

const BEFORE_WRITE = ["command.validated", "commit.enter", "append.before"];
const AFTER_SYNC = ["publish.before", "publish.after", "respond.before"];
const add = { body: { add: ["GPT-4"] } };

test("a command passes the named steps in this order", async () => {
  const { client, seams } = await startTestServer();
  seams.steps.passed.length = 0;
  (await client.call("changeGlossary", add)).ok();
  assert.deepEqual(seams.steps.passed, [
    "command.validated", "commit.enter", "append.before", "append.partial", "sync.before", "sync.after",
    "publish.before", "publish.after", "respond.before",
  ]);
});

describe("a failure at a step", () => {
  for (const step of BEFORE_WRITE) {
    test(`${step}: nothing is recorded, the server goes on, the key can be used again`, async () => {
      const { client, root, seams } = await startTestServer();
      const key = randomUUID();
      seams.steps.fail(step);
      (await client.call("changeGlossary", { ...add, key })).refused("internal");
      assert.equal(ledgerOf(root).length, 3);
      assert.equal((await client.call("changeGlossary", { ...add, key })).ok().changed, true);
      assert.equal(ledgerOf(root).length, 4);
    });
  }

  test("sync: the outcome is unknown, for this key until the restart, and nothing more is written", async () => {
    const { client, root, seams } = await startTestServer();
    const stream = await client.stream();
    await stream.until("status");
    const key = randomUUID();
    seams.sync.failNext();
    (await client.call("changeGlossary", { ...add, key })).refused("outcome_unknown");
    (await client.call("changeGlossary", { ...add, key })).refused("outcome_unknown");
    (await client.call("changeGlossary", add)).refused("read_only");
    const { status } = (await client.call("getHealth")).ok();
    assert.deepEqual([status.state, status.reason], ["read_only", "write_failed"]);
    // Nobody may see an event that is perhaps not on the drive.
    assert.equal((await stream.next())?.event, "status");
    assert.equal(ledgerOf(root).length, 4);
  });

  test("respond.before: the event is recorded, and the same key returns it", async () => {
    const { client, root, seams } = await startTestServer();
    const key = randomUUID();
    seams.steps.fail("respond.before");
    assert.equal((await client.call("changeGlossary", { ...add, key })).refused("internal").applied, "unknown");
    assert.equal((await client.call("changeGlossary", { ...add, key })).headers.get("idempotency-replayed"), "true");
    assert.equal(ledgerOf(root).length, 4);
  });
});

test("a held command holds nobody else, and a repeated key waits for its result", async () => {
  const { client, root, seams } = await startTestServer();
  const key = randomUUID();
  const hold = seams.steps.hold("command.validated");
  const first = client.call("changeGlossary", { ...add, key });
  await hold.reached;
  (await client.call("getHealth")).ok();
  (await client.call("changeGlossary", { body: { add: ["H2O"] } })).ok();
  const second = client.call("changeGlossary", { ...add, key });
  hold.release();
  const [one, two] = [await first, await second];
  assert.equal(one.ok().cursor, two.ok().cursor);
  assert.equal(two.headers.get("idempotency-replayed"), "true");
  assert.equal(ledgerOf(root).length, 5);
});

describe("SIGKILL at a step, then the shipped entry point on the same folder", () => {
  for (const step of [...BEFORE_WRITE, "sync.before", "sync.after", ...AFTER_SYNC]) {
    test(`${step}: the repeated key leads to one event`, async () => {
      const root = newProject();
      // Other modules commit after the start, too. What counts begins with our command.
      const doomed = await startProcess(root, { step, ...(step !== "command.validated" && { from: "command.validated" }) });
      const key = randomUUID();
      const seen = cursorOf(ledgerOf(root).at(-1)!);
      await assert.rejects(doomed.client.call("changeGlossary", { ...add, key, seen }));
      assert.deepEqual(await doomed.exited, { code: null, signal: "SIGKILL" });

      const next = await startProcess(root);
      const answer = await next.client.call("changeGlossary", { ...add, key, seen });
      assert.equal(answer.ok().changed, true);
      assert.equal(answer.headers.get("idempotency-replayed"), BEFORE_WRITE.includes(step) ? null : "true");
      assert.equal(ledgerOf(root).filter(({ type }) => type === "glossary.updated").length, 1);
      assert.equal(ledgerOf(root).filter(({ type }) => type === "ledger.lock_recovered").length, 1);
    });
  }

  test("append.partial: half a line stops the next start with the reason", async () => {
    const root = newProject();
    const doomed = await startProcess(root, { step: "append.partial" });
    await assert.rejects(doomed.client.call("changeGlossary", add));
    await doomed.exited;
    const next = await startProcess(root);
    assert.equal(next.line?.ok === false && next.line.error.code, "ledger_torn");
  });
});
