// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { KERNEL_ACTOR, Ledger, systemRuntime } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import type { NewEvent } from "@keraia/schema";
import { ledgerOf, newProject } from "../support/project.ts";
import { withCore } from "../writer/support.ts";

const EVENTS = 100_000;

/** A project with so many events, which say little, so that what is measured grows with their number only. */
function longProject(): string {
  const root = newProject();
  const ledger = Ledger.open(projectPaths(root).ledger, { runtime: { ...systemRuntime, sync() {} } });
  for (let count = 0; count < EVENTS; count += 1_000) ledger.append(Array.from({ length: 1_000 }, () => ({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: ["GPT-4"], removed: [] } })));
  ledger.close();
  return root;
}

/** The most that this thread computes between two turns of the loop. Its own time, because the machine may be busy with something else. */
async function longestTurn(work: () => Promise<unknown>): Promise<number> {
  const used = () => { const { user, system } = process.threadCpuUsage(); return (user + system) / 1_000; };
  let [last, longest, isOver] = [used(), 0, false];
  const look = () => {
    const now = used();
    [longest, last] = [Math.max(longest, now - last), now];
    if (!isOver) setImmediate(look);
  };
  setImmediate(look);
  await work();
  isOver = true;
  await new Promise((resolve) => { setImmediate(resolve); });
  return longest;
}

test(`LIFE-12 with ${EVENTS} events neither the start nor a command, a refusal, a reader or the stop keeps the others waiting`, { timeout: 60_000 }, async () => {
  const root = longProject();
  let server!: Awaited<ReturnType<typeof withCore>>;
  // Three times, for the same reason as `best` below. The last server stays for the rest.
  const [starts, stops]: [number[], number[]] = [[], []];
  for (let time = 0; time < 3; time++) {
    if (time > 0) stops.push(await longestTurn(server.stop));
    starts.push(await longestTurn(async () => { server = await withCore({ root }); }));
  }
  const { client, core: { journal }, stop } = server;
  const added = (words: unknown): NewEvent => ({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: words as string[], removed: [] } });
  /** The best of a few, because now and then the memory is cleaned up. What grows with the ledger does so each time. */
  const best = async (work: () => Promise<unknown>) => Math.min(await longestTurn(work), await longestTurn(work), await longestTurn(work));
  const turns = {
    start: Math.min(...starts),
    command: await best(async () => (await client.call("changeGlossary", { body: { add: [randomUUID()] } })).ok()),
    // The second event is refused by the ledger itself, which then has to forget what it knows of the first.
    refusal: await best(() => assert.rejects(journal.record((tx) => { tx.append(added(["GPT-4"]), added(5)); }), /Expected array/)),
    reader: await best(async () => {
      const stream = await client.stream();
      while (stream.ledger.length < 2_000) await stream.next();
      stream.close();
    }),
    stop: Math.min(...stops, await longestTurn(stop)),
  };
  // The promise is for the machine of a person. The two shared processors of GitHub need up to three times as long.
  const most = process.env["CI"] ? 150 : 50;
  for (const [what, ms] of Object.entries(turns)) assert.ok(ms <= most, `${what}: ${ms.toFixed(0)} ms in one turn`);
  assert.ok(turns.command <= 5, `a command takes longer when the ledger is long: ${turns.command.toFixed(0)} ms`);
  assert.ok(ledgerOf(root).length > EVENTS);
});
