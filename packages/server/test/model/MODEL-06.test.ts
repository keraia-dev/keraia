// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { defineProvider } from "../../../providers/src/stream.ts";
import { breathe, calm, failure, type ModelServer, startModels, until } from "./support.ts";
import { type Answer, PROTOCOLS, type Protocol, answer, mute, sse, vendor } from "./wire.ts";

const tools = [{ name: "read", description: "Read", parameters: { type: "object", properties: { source: { type: "string" } }, required: ["source"], additionalProperties: false } }];
const request = { system: "You write.", messages: [{ role: "user" as const, text: "Go" }], tools };

/** Everything up to the middle of the arguments of a call, and then nothing. */
const halfACall = (protocol: Protocol): Answer => {
  const events = protocol.events({ text: "Let me look", calls: [{ id: "t1", name: "read", json: '{"source":"a' }], stop: protocol.words.calls });
  return sse(events.slice(0, events.findIndex((event) => JSON.stringify(event).includes("source")) + 1), "hold");
};
/** The same words again and again. */
const endless = (protocol: Protocol): Answer => (response, seen) => {
  const events = protocol.events({ text: "again ".repeat(2_000), stop: protocol.words.end });
  const at = events.findIndex((event) => JSON.stringify(event).includes("again"));
  sse(events.slice(0, at), "hold")(response, seen);
  const line = `event: content_block_delta\ndata: ${JSON.stringify(events[at])}\n\n`.repeat(20);
  const pump = () => { while (!response.destroyed && response.write(line)); };
  response.on("drain", pump);
  pump();
};
/** All four turns are free again: four requests go out together at once. */
async function assertFree(server: ModelServer, provider: { seen: unknown[] }) {
  const before = provider.seen.length;
  const controller = new AbortController();
  const calls = Array.from({ length: 4 }, () => server.call("main", { signal: controller.signal }));
  await until("four requests", () => provider.seen.length === before + 4);
  controller.abort();
  await Promise.all(calls);
}

for (const protocol of PROTOCOLS) {
  const cases: [string, (protocol: Protocol) => Answer, number][] = [["never answers", () => mute, 120_000], ["stops after half a call", halfACall, 60_000]];
  for (const [name, stub, limit] of cases) {
    test(`MODEL-06 a provider that ${name} is given up after its time, five times (${protocol.name})`, calm, async () => {
      const provider = await vendor(stub(protocol));
      const server = await startModels({ configs: { main: protocol.config(provider.url) } });
      const call = server.call("main", { request });
      const { clock } = server.seams;
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        while (provider.seen.length < attempt) { clock.advance(attempt === 1 ? 0 : 100); await breathe(1); }
        // What it has sent is here, and from now on it is silent.
        await breathe(30);
        clock.advance(limit - 1_000);
        await breathe(20);
        assert.equal(server.recorded("model.responded").length, attempt - 1, `attempt ${attempt} ended too early`);
        clock.advance(1_000);
        await until("the end of the attempt", () => server.recorded("model.responded").length === attempt);
      }
      const { outcome } = await server.pass(call);
      assert.deepEqual([failure(outcome).kind, outcome.ok || outcome.attempt], ["timeout", 5]);
      assert.deepEqual(server.recorded("model.responded").map(({ data }) => data.outcome === "error" && data.error), Array(5).fill("timeout"));
      await provider.hungUp;
      await assertFree(server, provider);
    });
  }

  test(`MODEL-06 a provider that never comes to an end is cut off (${protocol.name})`, { timeout: 60_000 }, async () => {
    const provider = await vendor(endless(protocol), answer(protocol, { text: "Done", stop: protocol.words.end }), mute);
    const server = await startModels({ configs: { main: protocol.config(provider.url) } });
    const { outcome } = await server.pass(server.call("main", { request }));
    assert.deepEqual(outcome.ok && [outcome.response.text, outcome.response.attempt], ["Done", 2]);
    const [cut] = server.recorded("model.responded");
    assert.ok(cut!.data.outcome === "error" && cut!.data.error === "timeout");
    await provider.hungUp;
    await assertFree(server, provider);
  });

  test(`MODEL-06 a slow model is waited for, as long as the file says (${protocol.name})`, calm, async () => {
    const good = answer(protocol, { text: "Slow", stop: protocol.words.end });
    const wait = async (timeouts: { first_byte_s?: number; gap_s?: number } | undefined, silence: number) => {
      const { promise, resolve } = Promise.withResolvers<() => void>();
      const provider = await vendor((response, seen) => resolve(() => good(response, seen)), good);
      const server = await startModels({ configs: { main: { ...protocol.config(provider.url), ...(timeouts && { timeouts }) } } });
      const call = server.call("main", { request });
      const go = await promise;
      await breathe(20);
      server.seams.clock.advance(silence);
      await breathe(20);
      go();
      const { outcome } = await server.pass(call, 100);
      return outcome.ok && outcome.response.attempt;
    };
    assert.equal(await wait(undefined, 108_000), 1);
    assert.equal(await wait(undefined, 121_000), 2);
    assert.equal(await wait({ first_byte_s: 7_200 }, 6_480_000), 1);
    assert.equal(await wait({ first_byte_s: 5 }, 6_000), 2);
  });
}

test("MODEL-06 the runtime has no limit of its own that would come first", calm, async () => {
  // Bun gives up on a silent connection after 360 s, which nobody can wait for here.
  const real = globalThis.fetch;
  const limits: unknown[] = [];
  globalThis.fetch = ((url: string, init: { timeout?: unknown }) => { if (!("unix" in init)) limits.push(init.timeout); return real(url, init as RequestInit); }) as typeof fetch;
  try {
    for (const protocol of PROTOCOLS) {
      const provider = await vendor(answer(protocol, { text: "x", stop: protocol.words.end }));
      const server = await startModels({ configs: { main: protocol.config(provider.url) } });
      assert.ok((await server.pass(server.call("main"))).outcome.ok);
    }
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(limits, [false, false]);
});

test("MODEL-06 after an hour of sleep what has arrived counts", calm, async () => {
  // When the machine wakes up, the timer that is overdue comes first and what lies in the socket second.
  const arrived = Promise.withResolvers<void>();
  const listening = Promise.withResolvers<void>();
  const server = await startModels({ models: { open: () => provider } });
  const provider = defineProvider({ provider: "faux", model: "faux-1" }, async function* () {
    yield { type: "response_meta", model: "faux-1" };
    listening.resolve();
    await arrived.promise;
    yield { type: "text_delta", text: "Here" };
    yield { type: "stop", reason: "end", raw: "{}" };
  }, { time: server.seams.clock });
  const call = server.call("main");
  await listening.promise;
  await breathe();
  server.seams.clock.stall(3_600_000);
  setImmediate(() => arrived.resolve());
  server.seams.clock.advance(0);
  const { outcome } = await server.pass(call);
  assert.deepEqual(outcome.ok && [outcome.response.text, outcome.response.attempt], ["Here", 1]);
});
