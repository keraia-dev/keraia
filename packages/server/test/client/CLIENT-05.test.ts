// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Fold, type FoldListener } from "../../src/client/fold.ts";
import { FrameParser } from "../../src/client/frames.ts";
import type { LedgerEvent, StreamFrame } from "../../src/contract/index.ts";
import { encode, examples, scripted } from "./scripted.ts";
import { follow, seqs, upTo } from "./support.ts";

type Recorded = { event: string; id?: string; data: Record<string, any> };
const HELLO: Recorded = { event: "hello", data: { api: "1.0", projection: "p", project: "P", instance: "I", head: "0.0", heartbeatMs: 15_000 } };
const story: Recorded[] = examples("session.sse.jsonl").map(({ frame }) => frame as Recorded);
const seqOfFrame = ({ id }: Recorded): number => Number(id!.split(".")[0]);
/** What a server sends to a client that has everything up to `after`: whatever came behind that event. Live text begins at its beginning. */
function bytesAfter(frames: Recorded[], after: number): Buffer {
  const from = frames.findIndex((frame) => frame.event === "ledger" && seqOfFrame(frame) === after) + 1;
  const isOpen = ({ event, data }: Recorded) => event === "delta" && !frames.slice(0, from).some((other) => other.data["type"] === "model.responded" && other.data["data"].call === data["call"]);
  return Buffer.from([HELLO, ...frames.slice(0, from).filter(isOpen), ...frames.slice(from)].map(({ event, data, id }) => encode(event, data, id)).join(""));
}

function reader(events: LedgerEvent[] = [], more: Partial<FoldListener> = {}) {
  const fold = new Fold({ event: (event) => { events.push(event); }, caughtUp() {}, otherRules() {}, ...more });
  let parser = new FrameParser();
  return {
    fold, events,
    read(bytes: Uint8Array) { for (const frame of parser.push(bytes)) assert.equal(fold.take(frame), "ok"); },
    reconnect() { fold.disconnected(); parser = new FrameParser(); },
  };
}
const stateOf = ({ cursor, sessions, jobs, words, status }: Fold) => ({ cursor, status, sessions: [...sessions], jobs: [...jobs], words: [...words] });

describe("CLIENT-05", () => {
  // A part of the recorded session with every kind of frame but `behind`, and texts that end while it runs.
  const frames = story.slice(0, 46).filter(({ event }) => event !== "behind" && event !== "caught_up");
  const whole = bytesAfter(frames, -1);
  const uncut = reader();
  uncut.read(whole);

  test("CLIENT-05 a stream cut at any byte and resumed from the cursor gives what an uncut one gives", () => {
    assert.ok(whole.length > 10_000 && frames.some(({ event }) => event === "delta"), "the part of the session is too small to prove anything");
    for (let cut = 0; cut <= whole.length; cut++) {
      const client = reader();
      client.read(whole.subarray(0, cut));
      const { cursor } = client.fold;
      // Only frames whose empty line had arrived count.
      const complete = whole.subarray(0, cut).toString("latin1").split("\n\n").slice(0, -1).filter((frame) => frame.startsWith("event: ledger")).length;
      assert.equal(client.events.length, complete, `cut at ${cut}`);
      client.reconnect();
      client.read(bytesAfter(frames, cursor === undefined ? -1 : Number(cursor.split(".")[0])));
      assert.deepEqual(client.events.map(({ seq }) => seq), uncut.events.map(({ seq }) => seq), `cut at ${cut}`);
      if (cut % 53 === 0) assert.deepEqual([client.events, stateOf(client.fold)], [uncut.events, stateOf(uncut.fold)], `cut at ${cut}`);
    }
  });

  test("CLIENT-05 the bytes may come in any portions, also between the two line feeds and inside a character", () => {
    const text = Buffer.from([HELLO, { event: "ledger", id: "0.a", data: { seq: 0, type: "x", data: { text: "Ü 𝛼 ✓ — é" } } }].map(({ event, data, id }) => encode(event, data, id as string | undefined)).join(""));
    const expected = new FrameParser().push(text);
    assert.equal(expected.length, 2);
    for (let size = 1; size < 40; size++) {
      const parser = new FrameParser();
      const got: StreamFrame[] = [];
      for (let at = 0; at < text.length; at += size) got.push(...parser.push(text.subarray(at, at + size)));
      assert.deepEqual(got, expected, `portions of ${size}`);
    }
  });

  test("CLIENT-05 a client that dies while it applies an event gets that event again, and applying one twice changes nothing", () => {
    let dies = true;
    const events: LedgerEvent[] = [];
    const client = reader(events, { event(event) { if (event.seq === 3 && dies) throw new Error("died"); events.push(event); } });
    assert.throws(() => client.read(whole), /died/);
    assert.equal(client.fold.cursor, frames.find((frame) => frame.event === "ledger" && seqOfFrame(frame) === 2)!.id, "the cursor is that of the last event that was applied");
    dies = false;
    client.reconnect();
    client.read(whole);
    assert.deepEqual([events, stateOf(client.fold)], [uncut.events, stateOf(uncut.fold)]);
    client.reconnect();
    client.read(whole);
    assert.deepEqual(events, uncut.events);
  });

  test("CLIENT-05 over a socket: the connection ends in the middle of event 5, and the client goes on behind 4", async () => {
    const server = await scripted();
    for (let n = 3; n < 8; n++) server.record("handle.issued", { handle: `q:0000${n}`, kind: "search" });
    let cuts = 0;
    server.onStream = (stream) => {
      if (cuts++ > 0) return server.catchUp(stream);
      server.hello(stream);
      const [before, half] = [server.ledger.slice(0, 5), server.ledger[5]!];
      for (const { id, data } of before) stream.send("ledger", data, id);
      stream.raw(encode("ledger", half.data, half.id).slice(0, -1));
      setTimeout(() => stream.end(), 20);
    };
    const seen = follow(server.root, { after: "start" });
    await seen.live();
    assert.deepEqual(seqs(seen), upTo(7));
    assert.equal(server.streams[1]!.after, server.ledger[4]!.id);
  });

  test("CLIENT-05 a frame nobody can read is a fault of the connection, and three at one place are said", async () => {
    const server = await scripted();
    server.onStream = (stream) => {
      server.hello(stream);
      stream.raw("event: ledger\nid: 3.0000000000000000\ndata: {\"seq\":3,\n\n");
    };
    const seen = follow(server.root);
    await seen.until("the client gives up", () => seen.client.phase === "failed");
    assert.deepEqual([seen.client.problem!.code, server.streams.length, seen.events], ["gap", 3, []]);
  });
});
