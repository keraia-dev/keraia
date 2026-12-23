// SPDX-License-Identifier: AGPL-3.0-only

// In real time, because the limit of an idle connection is one of Bun and knows nothing of our clock.

import assert from "node:assert/strict";
import { test } from "node:test";
import { LIMITS } from "../../src/limits.ts";
import { systemSeams } from "../../src/seams.ts";
import { startOnPort } from "../http/support.ts";
import { testSeams } from "../support/seams.ts";
import { bench } from "./bench.ts";

/** Reads for this long, or to the end, and returns how long that was. */
async function livesFor(url: string, init: object, ms: number): Promise<{ lived: number; text: string }> {
  const abort = new AbortController();
  const began = performance.now();
  const response = await fetch(url, { ...init, signal: abort.signal });
  const reader = response.body!.getReader();
  let text = "";
  const timer = setTimeout(() => abort.abort(), ms);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
  } catch {
    // Aborted, or cut by the server.
  }
  clearTimeout(timer);
  return { lived: performance.now() - began, text };
}

test("STREAM-18 heartbeats keep a silent stream alive on both transports, and without them it is cut", { timeout: 60_000 }, async () => {
  const server = async (heartbeatMs: number) => {
    const made = await startOnPort({ seams: { ...testSeams(), clock: systemSeams().clock } as never, limits: { published: { ...LIMITS.published, heartbeatMs }, stalledConnectionMs: 8_000 } });
    const headers = { ...made.good, "X-Keraia-Client": "keraia-test/0" };
    return { ...made, socketCall: { unix: made.socket, headers: { "X-Keraia-Client": "keraia-test/0" } }, portCall: { headers }, url: `http://127.0.0.1:${made.port}/v1/events?after=start` };
  };
  const [beating, silent] = [await server(2_000), await server(600_000)];
  const lasting = 20_000;
  const [socket, port, cutSocket, cutPort] = await Promise.all([
    livesFor("http://localhost/v1/events?after=start", beating.socketCall, lasting), livesFor(beating.url, beating.portCall, lasting),
    livesFor("http://localhost/v1/events?after=start", silent.socketCall, lasting), livesFor(silent.url, silent.portCall, lasting),
  ]);
  await Promise.all([beating.stop(), silent.stop()]);
  for (const { lived, text } of [socket, port]) {
    assert.ok(lived >= lasting - 100, `cut after ${lived} ms`);
    const beats = text.match(/^event: heartbeat$/gm)!.length;
    assert.ok(beats >= 5 && beats <= 10, `${beats} heartbeats`);
  }
  // This is why they are there. If a new version of Bun changes it, the limits have to be looked at again.
  // Bun counts the silence in steps of 4 s, so 8 s of it can end soon after the first step.
  for (const { lived } of [cutSocket, cutPort]) assert.ok(lived > 4_000 && lived < lasting - 100, `an idle connection lived ${lived} ms`);
});

test("STREAM-18 a heartbeat is an event with the position of the client, every 15 seconds and only then", async () => {
  const { ledger, seams, open } = bench();
  const reader = open();
  await reader.until("status");
  const { cursorOf } = await import("../../src/ports/index.ts");
  for (let beat = 1; beat <= 8; beat++) {
    seams.clock.advance(14_999);
    seams.clock.advance(1);
    const frame = await reader.until("heartbeat");
    assert.deepEqual(frame.data, { head: cursorOf(ledger.head), at: new Date(seams.clock.now()).toISOString() });
  }
  assert.equal(reader.frames.filter(({ event }) => event === "heartbeat").length, 8);
});
