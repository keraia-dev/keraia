// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { LedgerEvent } from "@keraia/schema";
import type { LedgerPage } from "../../src/contract/index.ts";
import type { TestClient } from "../support/client.ts";
import { startProcess } from "../support/process.ts";
import { ledgerOf } from "../support/project.ts";
import { KERNEL } from "./events.ts";
import { mixedDocument, serve } from "./support.ts";

/** Reads like the contract says: on from the last cursor, done at `more: false`. `between` runs after each page. */
async function readAll(client: TestClient, params: { limit?: number; type?: string }, between: (page: LedgerPage) => Promise<unknown> | void = () => {}, after?: string): Promise<LedgerEvent[]> {
  const events: LedgerEvent[] = [];
  for (let more = true; more;) {
    const page: LedgerPage = (await client.call("listLedgerEvents", { params: { ...params, ...(after !== undefined && { after }) } as never })).ok();
    events.push(...(page.events as LedgerEvent[]));
    assert.ok(page.last !== undefined || !page.more, "a page that is not the last one says where to go on");
    after = page.last ?? after;
    more = page.more;
    await between(page);
  }
  return events;
}

test("READ-13 pages of any size give the ledger as it is on the disk, also with what was appended meanwhile", async () => {
  const { desk } = mixedDocument();
  const server = await serve(desk);
  let left = 5;
  const events = await readAll(server.client, { limit: 7 }, () => (left-- > 0 ? server.record({ type: "glossary.updated", actor: KERNEL, data: { added: [`T${left}`], removed: [] } }) : undefined));
  assert.deepEqual(events, ledgerOf(server.root));
  assert.equal(events.filter(({ type }) => type === "glossary.updated").length, 5);
});

test("READ-13 a page ends early at its limit of bytes and says that there is more, and a line larger than the limit still comes", async () => {
  const { desk } = mixedDocument();
  const server = await serve(desk, { limits: { ledgerPageBytes: 1_500 } });
  const sizes: number[] = [];
  const events = await readAll(server.client, { limit: 500 }, ({ events, more }) => {
    sizes.push(events.length);
    assert.ok(events.length > 0);
    assert.ok(events.length === 1 || Buffer.byteLength(JSON.stringify(events)) <= 1_500 + events.length + 1);
    if (sizes.length < 5) assert.equal(more, true);
  });
  assert.deepEqual(events, ledgerOf(server.root));
  assert.ok(sizes.length > 10 && sizes.includes(1), "some lines are larger than a page");
});

test("READ-13 a filter leaves lines out and never hides that there are more", async () => {
  const { desk } = mixedDocument();
  // The ledger is read in slices of a few lines, and many of them have nothing for the filter.
  const server = await serve(desk, { limits: { replayBatchBytes: 2_000 } });
  const all = ledgerOf(server.root);
  for (const type of ["check", "check.recorded", "claim.asserted", "session", "bundle"]) {
    assert.deepEqual(await readAll(server.client, { type, limit: 3 }), all.filter((event) => event.type === type || event.type.startsWith(`${type}.`)), type);
  }
});

test("READ-13 a cursor of another ledger is refused, not read from the beginning", async () => {
  const { desk } = mixedDocument();
  const server = await serve(desk);
  (await server.client.call("listLedgerEvents", { params: { after: "5.0123456789abcdef" } })).refused("history_diverged");
  (await server.client.call("listLedgerEvents", { params: { after: `${ledgerOf(server.root).length + 5}.0123456789abcdef` } })).refused("history_diverged");
});

test("READ-13 the server dies inside a page: the reader has an error and no end, goes on, and has every line once", async () => {
  const { desk } = mixedDocument();
  const { root } = desk.project.paths;
  desk.project.close();
  const first = await startProcess(root, { step: "read.taken", after: 2 });
  const events: LedgerEvent[] = [];
  let last: string | undefined;
  await assert.rejects(readAll(first.client, { limit: 10 }, (page) => { events.push(...(page.events as LedgerEvent[])); last = page.last; }));
  assert.equal(events.length, 20);
  assert.equal((await first.exited).signal, "SIGKILL");
  const second = await startProcess(root);
  events.push(...(await readAll(second.client, { limit: 10 }, undefined, last)));
  const file = ledgerOf(root);
  // With the line in which the second start says that it took over the lock.
  assert.deepEqual(events, file);
  second.signal("SIGKILL");
});
