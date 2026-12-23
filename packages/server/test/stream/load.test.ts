// SPDX-License-Identifier: AGPL-3.0-only

// How much memory and time many clients cost, over a real socket. The printed numbers depend on the machine and on what
// else runs there; what is asserted is generous and depends on the design: one slow client costs nobody anything.

import assert from "node:assert/strict";
import { connect } from "node:net";
import { test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { LedgerEvent } from "@keraia/schema";
import { SAMPLES } from "../../../schema/test/samples.ts";
import { withCore } from "../writer/support.ts";
import { SESSION, calls, draft, settle, ulid, upTo } from "./bench.ts";

const MIB = 2 ** 20;
const memory = () => { Bun.gc(true); return process.memoryUsage().rss / MIB; };
const percentile = (values: number[], part: number) => values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * part))]!;
const REQUEST = "GET /v1/events?after=start HTTP/1.1\r\nHost: localhost\r\nX-Keraia-Client: keraia-test/0\r\n\r\n";

/** Counts instead of keeping, so that the client in this process costs next to nothing. */
function follow(socket: string) {
  const client = { last: -1, live: false, onEvent: (_seq: number) => {}, pause: () => {}, resume: () => {}, close: () => {}, broken: "" };
  const connection = connect({ path: socket });
  let rest = "";
  connection.on("error", () => {});
  connection.on("data", (bytes) => {
    const lines = (rest + bytes.toString("latin1")).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (line.startsWith("id: ")) {
        const seq = Number.parseInt(line.slice(4), 10);
        if (seq !== client.last + 1) client.broken ||= `${seq} after ${client.last}`;
        client.last = seq;
        client.onEvent(seq);
      } else if (line === "event: caught_up") client.live = true;
      else if (line === "event: behind") client.live = false;
    }
  });
  connection.write(REQUEST);
  client.pause = () => { connection.pause(); };
  client.resume = () => { connection.resume(); };
  client.close = () => { connection.destroy(); };
  return client;
}

test("many clients, one of which never reads: memory, delay and the replay of a long ledger", { timeout: 120_000 }, async () => {
  const { client, core, seams, records } = await withCore();
  const term = (name: string, size: number) => ({ type: "glossary.updated" as const, actor: KERNEL_ACTOR, data: { added: [name + "y".repeat(size)], removed: [] } });
  const HISTORY = 20_000;
  for (let done = 0; done < HISTORY; done += 500) await core.journal.record((tx) => { for (let n = 0; n < 500; n++) tx.append(term(`h${done + n}`, 200)); });
  const empty = memory();

  // 32 clients at once read the whole ledger, four at a time.
  const [began, used] = [performance.now(), process.cpuUsage()];
  const clients = upTo(31).map(() => follow(client.socket));
  let longest = 0;
  for (let tick = performance.now(); clients.some(({ live }) => !live); tick = performance.now()) {
    await new Promise((resolve) => { setTimeout(resolve, 1); });
    longest = Math.max(longest, performance.now() - tick);
  }
  const [replay, cpu] = [performance.now() - began, process.cpuUsage(used)];
  const joined = memory();

  // The last one stops reading, and stays that way while everybody else gets events and live text.
  const [dead, ...reading] = [clients.at(-1)!, ...clients.slice(0, -1)];
  dead.pause();
  const recorded = new Map<number, number>();
  const commits: number[] = [];
  let delays: number[] = [];
  for (const one of reading) one.onEvent = (seq) => { const at = recorded.get(seq); if (at !== undefined) delays.push(performance.now() - at); };
  const call = ulid(700);
  const hashIn = (type: "config.recorded" | "policy.recorded") => (records.history.after(-1, Infinity).find((event) => event.type === type) as LedgerEvent<typeof type>).data.hash;
  const { continues: _, ...session } = SAMPLES["session.started"][0]!;
  await core.journal.record((tx) => {
    for (const { type, data } of [draft("session.started", { ...session, config: hashIn("config.recorded"), policy: hashIn("policy.recorded") }), calls.start(call)]) tx.append({ type, data, actor: KERNEL_ACTOR, session: SESSION } as never);
  });
  const send = async (name: string) => {
    const start = performance.now();
    const { events } = await core.journal.record((tx) => tx.append(term(name, 2_000)));
    const now = performance.now();
    commits.push(now - start);
    recorded.set(events[0]!.seq, now);
    core.live.text({ session: SESSION, call, attempt: 1, text: "Dense retrieval wins. " });
  };
  const arrived = async () => {
    const last = Math.max(...recorded.keys());
    for (const wait = performance.now(); reading.some((one) => one.last < last); await settle(1)) assert.ok(performance.now() - wait < 20_000, "the others did not reach the end");
    const sorted = delays;
    delays = [];
    assert.equal(sorted.length, recorded.size * reading.length);
    recorded.clear();
    return sorted;
  };

  // 100 events per second, more than any session makes, for 5 seconds.
  for (let count = 0; count < 500; count++) {
    await send(`p${count}`);
    seams.clock.advance(10);
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
  const paced = await arrived();

  // 2,000 events of 2 KB as fast as they can be recorded. Now a delay is the time that a queue of 120 MB needs.
  const burst = performance.now();
  for (let count = 0; count < 2_000; count++) {
    await send(`b${count}`);
    if (count % 5 === 0) await settle(1);
  }
  const written = performance.now() - burst;
  await arrived();
  const drained = performance.now() - burst;
  const loaded = memory();
  assert.deepEqual(clients.map(({ broken }) => broken).filter(Boolean), []);
  assert.ok(dead.last < reading[0]!.last);

  const ms = (value: number) => Number(value.toFixed(2));
  console.log(JSON.stringify({
    clients: clients.length, history: HISTORY, "replay of all, ms": Math.round(replay), "cpu of server and clients for it, ms": Math.round((cpu.user + cpu.system) / 1_000), "longest gap of the loop, ms": Math.round(longest),
    "MiB with the ledger": Math.round(empty), "MiB with 32 live clients": Math.round(joined), "MiB at the end, one client stalled": Math.round(loaded),
    "delay at 100 events per second, ms": { p50: ms(percentile(paced, 0.5)), p99: ms(percentile(paced, 0.99)) },
    "burst of 2,000 events, ms": { recorded: Math.round(written), "with all clients": Math.round(drained) },
    "commit, ms": { p50: ms(percentile(commits, 0.5)), p99: ms(percentile(commits, 0.99)) },
  }, null, 1));
  assert.ok(joined - empty < clients.length * 4, `${joined - empty} MiB for 32 clients`);
  assert.ok(loaded - joined < 100, `${loaded - joined} MiB more after the burst`);
  assert.ok(percentile(paced, 0.5) < 100, "half of all frames need longer than 100 ms");
  for (const one of clients) one.close();
});
