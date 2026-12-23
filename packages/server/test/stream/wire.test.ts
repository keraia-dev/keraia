// SPDX-License-Identifier: AGPL-3.0-only

// What only a real socket shows: Bun buffers, closes and reports in its own way.

import assert from "node:assert/strict";
import { type Socket, connect } from "node:net";
import { test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import { createStream } from "../../src/stream/index.ts";
import { startOnPort } from "../http/support.ts";
import { startTestServer } from "../support/server.ts";
import { within } from "../support/wait.ts";
import { withCore } from "../writer/support.ts";
import { FastReader, seqs, settle, streams, upTo } from "./bench.ts";

const REQUEST = (method: string, headers: Readonly<Record<string, string>>) => `${method} /v1/events?after=start HTTP/1.1\r\n${Object.entries({ Host: "localhost", "X-Keraia-Client": "keraia-test/0", ...headers }).map(([name, value]) => `${name}: ${value}\r\n`).join("")}\r\n`;

/** Sends a request and, if asked, waits until the answer has come this far. */
async function connected(to: { path: string } | { port: number }, request: string, mark?: string): Promise<Socket> {
  for (;;) {
    const socket = await tried(to, request, mark);
    if (socket) return socket;
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
}
/** `undefined` if there was no place: the server hears in its own time that others have left. */
async function tried(to: { path: string } | { port: number }, request: string, mark?: string): Promise<Socket | undefined> {
  const socket = connect({ ...to, allowHalfOpen: true });
  socket.on("error", () => {});
  let text = "";
  const arrived = Promise.withResolvers<void>();
  socket.on("data", (bytes) => { text += String(bytes); if (mark && (text.includes(mark) || text.includes("too_many_streams"))) arrived.resolve(); });
  socket.write(request);
  if (mark) await within(arrived.promise, () => `${mark} did not come: ${text.slice(0, 300)}`);
  if (!text.includes("too_many_streams")) return socket;
  socket.destroy();
  return undefined;
}

const LEAVING: Record<string, { method?: string; mark?: string; go(socket: Socket): void }> = {
  "closes": { mark: "event: status", go: (socket) => { socket.destroy(); } },
  "closes while it reads history": { mark: "event: hello", go: (socket) => { socket.destroy(); } },
  "is reset": { mark: "event: hello", go: (socket) => { socket.resetAndDestroy(); } },
  "half-closes": { mark: "event: status", go: (socket) => { socket.end(); } },
  "leaves before the answer": { go: (socket) => { socket.destroy(); } },
  "asks with HEAD": { method: "HEAD", mark: "HTTP/1.1 405", go: (socket) => { socket.destroy(); } },
};
for (const [how, { method = "GET", mark, go }] of Object.entries(LEAVING)) {
  test(`STREAM-20 on both transports 100 clients leave nothing behind: a client that ${how}`, { timeout: 60_000 }, async () => {
    const server = await startOnPort({ limits: streams(12) });
    const staying = await server.client.stream();
    await staying.until("status");
    for (const [to, headers] of [[{ path: server.socket }, {}], [{ port: server.port }, server.good]] as const) {
      for (let round = 0; round < 100; round += 10) {
        const sockets = await Promise.all(upTo(9).map(() => connected(to, REQUEST(method, headers), mark)));
        for (const socket of sockets) go(socket);
      }
    }
    // Eleven places are free, and not one more: the last is taken by the client that stayed.
    const eleven = await within(Promise.all(upTo(10).map(() => connected({ path: server.socket }, REQUEST("GET", {}), "event: status"))), () => `places are still taken after a client ${how}`);
    assert.equal(await tried({ path: server.socket }, REQUEST("GET", {}), "event: status"), undefined);
    for (const socket of eleven) socket.destroy();
    (await server.client.call("changeGlossary", { body: { add: ["T1"] } })).ok();
    assert.equal((await staying.until("ledger")).data.seq, 3);
    assert.deepEqual(server.seams.log.entries.filter(({ level }) => level === "error"), []);
  });
}

test("STREAM-03 a client that vanishes while events are sent costs neither the command nor the others anything", async () => {
  const { client, seams } = await startTestServer();
  const [one, three] = [await client.stream(), await client.stream()];
  const second = await connected({ path: client.socket }, REQUEST("GET", {}), "event: status");
  for (const reader of [one, three]) await reader.until("status");
  second.destroy();
  for (let count = 0; count < 5; count++) assert.equal((await client.call("changeGlossary", { body: { add: [`T${count}`] } })).status, 200);
  for (const reader of [one, three]) {
    await reader.until("ledger", ({ data }) => data.seq === 7);
    assert.deepEqual(seqs(reader.frames), upTo(7));
  }
  assert.deepEqual(seams.log.entries.filter(({ level }) => level === "error"), []);
});

test("STREAM-03 a ledger that cannot be read for a moment ends the streams that need it, whole and with their places given back", async () => {
  let broken = false;
  const { client, seams } = await startTestServer({
    limits: streams(2),
    parts: {
      createStream(deps) {
        const { history } = deps;
        const after = (seq: number, bytes: number) => { if (broken && seq > 0) throw new Error("EIO"); return history.after(seq, bytes); };
        return createStream({ ...deps, history: { get head() { return history.head; }, get bytes() { return history.bytes; }, read: (build) => history.read(build), find: (cursor) => history.find(cursor), command: (key) => history.command(key), after } });
      },
    },
  });
  const live = await client.stream();
  await live.until("status");
  broken = true;
  const replaying = await client.stream();
  // It has got whole frames only, as far as the ledger could be read, and goes on from the last.
  assert.deepEqual((await replaying.rest()).map(({ event }) => event), ["hello", "ledger", "ledger", "ledger"]);
  assert.equal((await client.call("changeGlossary", { body: { add: ["T1"] } })).status, 200);
  assert.deepEqual(await live.rest(), []);
  broken = false;
  const again = await Promise.all([client.stream(live.ledger.at(-1)!.id), client.stream(replaying.ledger.at(-1)!.id)]);
  for (const reader of again) assert.equal((await reader.until("caught_up")).data.head.split(".")[0], "3");
  const codes = seams.log.entries.filter(({ level }) => level === "error").map(({ code }) => code);
  assert.deepEqual(codes, ["stream_failed", "feed_failed"]);
});

/** Counts what arrives on a socket, piece by piece. */
function counting(path: string) {
  const socket = connect({ path });
  const seen = { socket, ids: [] as number[], events: new Map<string, number>(), ended: false, bytes: 0 };
  let rest = "";
  socket.on("error", () => {});
  socket.on("data", (bytes) => {
    seen.bytes += bytes.length;
    const lines = (rest + bytes.toString("latin1")).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (line.startsWith("id: ")) seen.ids.push(Number.parseInt(line.slice(4), 10));
      else if (line.startsWith("event: ")) seen.events.set(line.slice(7), (seen.events.get(line.slice(7)) ?? 0) + 1);
      // The last chunk of the answer.
      else if (line === "0\r") seen.ended = true;
    }
  });
  socket.write(REQUEST("GET", {}));
  /** Fails when nothing arrives any more, however long the whole takes. */
  const until = async (what: string, reached: () => boolean) => {
    for (let [bytes, since] = [seen.bytes, performance.now()]; !reached(); await settle(1)) {
      if (seen.bytes !== bytes) [bytes, since] = [seen.bytes, performance.now()];
      assert.ok(performance.now() - since < 10_000, `${what}: ${seen.ids.length} events, ${JSON.stringify([...seen.events])}`);
    }
  };
  return Object.assign(seen, { until });
}

test("STREAM-09 on a socket: 8 MiB pass a client that has stopped reading, which goes on where it was, or is closed after a minute", { timeout: 120_000 }, async () => {
  const { client, core, seams } = await withCore({ limits: { bufferedFrames: 256 } });
  const reading = new FastReader((await client.send("GET", "/v1/events?after=start")).body!);
  const [slow, dead] = [counting(client.socket), counting(client.socket)];
  for (const one of [slow, dead]) {
    await one.until("the beginning", () => one.events.has("status"));
    one.socket.pause();
  }
  while (!reading.events.has("status")) await reading.read();
  const before = process.memoryUsage().rss;
  for (let batch = 0; batch < 200; batch++) {
    const { events } = await core.journal.record((tx) => { for (let n = 0; n < 5; n++) tx.append({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: [`T${batch}x${n}${"y".repeat(8_000)}`], removed: [] } }); });
    // Nobody waits for the two: neither the writer nor the client that reads.
    while (reading.last < events.at(-1)!.seq) await reading.read();
  }
  assert.ok(!reading.events.has("behind"));
  const grown = (process.memoryUsage().rss - before) / 2 ** 20;
  // The ledger itself keeps every event in memory, and the reader made strings of them.
  assert.ok(grown < 200, `${grown} MiB more`);

  // One reads on after 50 seconds. The other never does.
  const { last } = reading;
  assert.ok(slow.ids.length < last / 2, `${slow.ids.length} events had left for a client that took none`);
  seams.clock.advance(50_000);
  slow.socket.resume();
  await slow.until("the slow client", () => slow.events.get("caught_up") === 2);
  assert.deepEqual(slow.ids, upTo(last));
  assert.equal(slow.events.get("behind"), 1);
  seams.clock.advance(10_001);
  // Its place is free. The socket itself is closed by the limit of idle connections, or here as soon as it reads.
  dead.socket.resume();
  await dead.until("the dead client", () => dead.ended);
  assert.ok(dead.ids.length < last / 2, `${dead.ids.length} events were waiting for a client that took none`);
  assert.deepEqual(dead.ids, upTo(dead.ids.length - 1));
  slow.socket.destroy();
  dead.socket.destroy();
});
