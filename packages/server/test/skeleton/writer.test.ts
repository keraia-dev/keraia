// SPDX-License-Identifier: AGPL-3.0-only

// The rules of the ports that every module relies on, seen from a handler: one command is one batch, and a state or a
// transaction is worthless after its call.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { NewEvent } from "@keraia/schema";
import { type Core, HumanContext, type Journal, Refusal, type State, type Transaction } from "../../src/ports/index.ts";
import { ledgerOf } from "../support/project.ts";
import { type TestServer, startTestServer } from "../support/server.ts";

const term = (name: string): NewEvent => ({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: [name], removed: [] } });

/** A server and the ports a module gets. */
async function withCore(): Promise<{ server: TestServer; core: Core; journal: Journal }> {
  let core: Core | undefined;
  const { createReview } = await import("../../src/review/index.ts");
  const empty = () => ({});
  const server = await startTestServer({
    parts: { modules: { read: empty, http: empty, review: (given) => createReview(core = given), sessions: empty, sources: empty, workspace: empty, settings: empty, audit: empty, build: empty, release: empty, bundle: empty } },
  });
  assert.ok(core);
  return { server, core, journal: core.journal };
}

describe("a transaction", () => {
  test("writes everything after decide has returned, as one command", async () => {
    const { server, journal } = await withCore();
    const { value, events, head } = await journal.record((tx) => {
      tx.append(term("A1"));
      tx.append(term("B2"), term("C3"));
      assert.equal(tx.head.seq, 2, "the state is that before the command");
      assert.equal(ledgerOf(server.root).length, 3);
      return "done";
    });
    assert.deepEqual([value, events.length, head.seq], ["done", 3, 5]);
    const written = ledgerOf(server.root).slice(3);
    assert.deepEqual(written.map(({ command }) => [command?.index, command?.count]), [[0, 3], [1, 3], [2, 3]]);
    assert.equal(new Set(written.map(({ command }) => command?.key)).size, 1);
  });

  test("writes nothing if decide throws, if an event is not valid, or if there are too many", async () => {
    const { server, journal } = await withCore();
    await assert.rejects(journal.record((tx) => { tx.append(term("A1")); throw new Refusal("not_found"); }), Refusal);
    await assert.rejects(journal.record((tx) => tx.append(term("A1"), { type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: [""], removed: [] } })));
    await assert.rejects(journal.record((tx) => tx.append(...Array.from({ length: 4_097 }, () => term("A1")))), { code: "payload_too_large" });
    await assert.rejects(journal.record((async (tx: Transaction) => { tx.append(term("A1")); }) as never), /synchronous/);
    assert.equal(ledgerOf(server.root).length, 3);
    assert.equal((await journal.record((tx) => tx.append(term("A1")))).head.seq, 3);
  });

  test("cannot be used after its call, and neither can a state", async () => {
    const { journal, core } = await withCore();
    let tx: Transaction | undefined;
    let state: State | undefined;
    await journal.record((given) => { tx = given; });
    core.history.read((given) => { state = given; });
    assert.throws(() => tx!.append(term("A1")), /had ended/);
    assert.throws(() => tx!.kernel.ledger.append([term("A1")]), /had ended/);
    assert.throws(() => state!.head, /had ended/);
  });

  test("lets a kernel command join, and stops one that reads what it has just appended", async () => {
    const { server, journal } = await withCore();
    await journal.record((tx) => {
      tx.append(term("A1"));
      tx.kernel.ledger.append([term("B2")]);
      tx.append(term("C3"));
    });
    assert.deepEqual(ledgerOf(server.root).slice(3).map(({ data }) => (data as { added: string[] }).added[0]), ["A1", "B2", "C3"]);
    await assert.rejects(journal.record((tx) => {
      tx.kernel.ledger.append([term("D4")]);
      void tx.kernel.ledger.head;
    }), /two commands/);
    assert.equal(ledgerOf(server.root).length, 6);
  });

  test("cannot begin inside another one", async () => {
    const { server } = await withCore();
    const { writer } = server.records;
    assert.throws(() => writer.commit(() => writer.commit(() => {})), /inside another/);
    let nested: unknown;
    writer.onDurable(() => { try { writer.commit(() => {}); } catch (error) { nested = error; } });
    writer.commit((tx) => tx.append(term("A1")));
    assert.match(String(nested), /inside another/);
  });
});

describe("a person", () => {
  const human = { kind: "human", username: "mallory" } as const;
  const asHuman = (actor: NewEvent["actor"]): NewEvent => ({ type: "glossary.updated", actor, data: { added: ["A1"], removed: [] } }) as NewEvent;

  test("cannot be named by the server's own work, nor another person by a request", async () => {
    const { server, journal } = await withCore();
    await assert.rejects(journal.record((tx) => tx.append(asHuman(human))), /no person asked/);
    const command = { key: randomUUID(), fingerprint: `hmac-sha256:${"0".repeat(64)}` } as const;
    const someone = HumanContext.of({ username: "researcher" });
    for (const other of [human, { ...someone.actor, display: "Somebody Else" }]) assert.throws(() => server.records.writer.commit((tx) => tx.append(asHuman(other)), { command, human: someone }), /another person/);
    assert.equal(server.records.writer.commit((tx) => tx.append(asHuman(someone.actor)), { command, human: someone }).events.length, 1);
  });

  test("never acts in a recovery", async () => {
    const { server } = await withCore();
    await assert.rejects(server.commands.recover({ name: "test", order: 1, closing: (tx) => tx.append(term("A1")) }), /may not be recorded here/);
    assert.equal(ledgerOf(server.root).length, 3);
  });
});

test("a listener that throws takes nothing from the others or from the command", async () => {
  const { server, journal } = await withCore();
  const heard: number[] = [];
  server.records.writer.onDurable(() => { throw new Error("secret text"); });
  server.records.writer.onDurable(({ events }) => { heard.push(events.length); });
  await journal.record((tx) => tx.append(term("A1"), term("B2")));
  assert.deepEqual(heard, [2]);
  const [entry] = server.seams.log.entries;
  assert.equal(entry?.code, "listener_failed");
  assert.doesNotMatch(JSON.stringify(entry), /secret/);
});

test("history finds only positions this ledger has, and returns batches without a gap", async () => {
  const { core: { history } } = await withCore();
  const all = history.after(-1, Number.MAX_SAFE_INTEGER);
  assert.deepEqual(all.map(({ seq }) => seq), [0, 1, 2]);
  assert.deepEqual(history.after(-1, 1).map(({ seq }) => seq), [0], "at least one");
  assert.deepEqual(history.after(2, 1), []);
  const hash = all[1]!.hash.slice(7, 23);
  assert.equal(history.find(`1.${hash}`)?.seq, 1);
  for (const wrong of [`2.${hash}`, `9.${hash}`, `1.${"0".repeat(16)}`, "1", "", `01.${hash}`, `1.${hash}0`]) assert.equal(history.find(wrong), undefined, wrong);
});

test("a blob is read whole or in ranges, and its salt never shows", async () => {
  const { core: { blobs, life } } = await withCore();
  for (const label of [{ class: "public" }, { class: "chat" }] as const) {
    const ref = await blobs.store("0123456789", label);
    assert.equal(Buffer.from(await blobs.read(ref)).toString(), "0123456789");
    const file = await blobs.open(ref);
    assert.deepEqual([file.size, await file.slice(2, 5).text(), await file.slice(0, file.size).text()], [10, "234", "0123456789"]);
  }
  await assert.rejects(blobs.open({ sha256: `sha256:${"0".repeat(64)}`, class: "public" }), { code: "missing" });
  assert.equal(life.status.state, "ready");
});
