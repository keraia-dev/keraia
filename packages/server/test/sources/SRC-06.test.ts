// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ExtractionOutcome } from "@keraia/kernel/core";
import { type StartWorkers, createExtractor } from "../../src/outside/extractor.ts";
import { fakeExtractor, handleFor, library, startSources } from "./support.ts";
import { badWorkers } from "./workers.ts";

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const reasonOf = (outcome: ExtractionOutcome): string => (outcome.ok ? "ok" : outcome.reason);
const RESULT = (await fakeExtractor().extract({ format: "pdf", bytes: bytesOf("%PDF-1.7\ntext"), deadlineMs: 1 }));

describe("SRC-06 the worker pool is exhausted", () => {
  test("SRC-06 a job that waits for its turn does not lose its deadline: a hundred of ten seconds, each with a minute", async () => {
    let most = 0;
    let running = 0;
    const server = await startSources({
      realExtractor: (around) => createExtractor(around, async () => ({
        version: "1", workers: {
          close: async () => {},
          extract: ({ deadlineMs }) => new Promise((resolve) => {
            most = Math.max(most, ++running);
            const end = (outcome: ExtractionOutcome) => () => { stop(); late(); running--; resolve(outcome); };
            const stop = around.clock.after(10_000, end(RESULT));
            const late = around.clock.after(deadlineMs, end({ ok: false, reason: "timeout" }));
          }),
        },
      })),
    });
    const since = server.seams.clock.monotonic();
    const outcomes = await server.passing(Promise.all(Array.from({ length: 100 }, (_, i) => server.core.extractor.extract({ format: "pdf", bytes: bytesOf(`file ${i}`), deadlineMs: 60_000 }))));
    assert.deepEqual(outcomes.map(reasonOf), outcomes.map(() => "ok"));
    assert.equal(most, 2, "two at a time");
    assert.ok(server.seams.clock.monotonic() - since >= 500_000, "the last one waited eight minutes");
  });

  test("SRC-06 workers that cannot be started end the job with that reason, are left alone for a minute, and the server goes on", async () => {
    const { site, papers: [paper] } = library({ doi: "10.1000/a" });
    let isPossible = false;
    let asked = 0;
    const start: StartWorkers = async () => {
      asked++;
      if (!isPossible) throw Object.assign(new Error("spawn EAGAIN"), { code: "EAGAIN" });
      return { version: "1", workers: { extract: (input) => fakeExtractor().extract(input), close: async () => {} } };
    };
    const server = await startSources({ site, realExtractor: (around) => createExtractor(around, start) });
    const handle = await handleFor(server, `doi:${paper!.doi}`);
    assert.equal((await server.call("read", { source: handle })).output.access, "metadata");
    const before = asked;
    for (let i = 0; i < 5; i++) assert.equal(reasonOf(await server.core.extractor.extract({ format: "pdf", bytes: bytesOf("x"), deadlineMs: 1_000 })), "worker_unavailable");
    assert.ok(asked <= before + 1, "no loop of starts");
    // Later there is room again, and the bytes are still there.
    isPossible = true;
    server.seams.clock.advance(60_000);
    assert.equal((await server.call("read", { source: handle })).output.access, "full_text");
    assert.equal(server.net.count(paper!.url), 1);
  });

  test("SRC-06 a process that dies at every start is tried three times and not in a loop", async () => {
    const workers = badWorkers("always dies");
    const server = await startSources({ realExtractor: (around) => createExtractor(around, workers.start) });
    for (let i = 0; i < 4; i++) assert.equal(reasonOf(await server.core.extractor.extract({ format: "pdf", bytes: bytesOf("echo"), deadlineMs: 1_000 })), "worker_unavailable");
    assert.equal(workers.starts(), 3);
  });

  test("SRC-06 an answer with the ID of another job is not taken for this one", async () => {
    const workers = badWorkers();
    const server = await startSources({ realExtractor: (around) => createExtractor(around, workers.start) });
    const run = async (what: string) => reasonOf(await server.core.extractor.extract({ format: "pdf", bytes: bytesOf(what), deadlineMs: 20_000 }));
    assert.equal(await run("another id"), "invalid_output");
    assert.equal(await run("echo"), "ok");
  });

  test("SRC-06 when too many wait, an import is told so and a session waits", async () => {
    const gate = Promise.withResolvers<void>();
    const extractor = async (): Promise<ExtractionOutcome> => { await gate.promise; return RESULT; };
    const server = await startSources({ realExtractor: (around) => createExtractor(around, async () => ({ version: "1", workers: { extract: extractor, close: async () => {} } })) });
    const add = (background: boolean, name: string) => server.core.extractor.extract({ format: "pdf", bytes: bytesOf(name), deadlineMs: 1_000, ...(background && { background }) } as Parameters<typeof server.core.extractor.extract>[0]);
    const waiting = Array.from({ length: 2 + 256 }, (_, i) => add(true, `import ${i}`));
    assert.equal(reasonOf(await add(true, "one too many")), "worker_unavailable");
    const session = add(false, "a session");
    gate.resolve();
    assert.equal(reasonOf(await session), "ok");
    assert.ok((await Promise.all(waiting)).every(({ ok }) => ok));
  });

  test("SRC-06 a reader who is stopped gives up the place in the line", async () => {
    const gate = Promise.withResolvers<void>();
    const seen: string[] = [];
    const server = await startSources({ realExtractor: (around) => createExtractor(around, async () => ({ version: "1", workers: { extract: async ({ bytes }) => { seen.push(new TextDecoder().decode(bytes)); await gate.promise; return RESULT; }, close: async () => {} } })) });
    const add = (name: string, signal?: AbortSignal) => server.core.extractor.extract({ format: "pdf", bytes: bytesOf(name), deadlineMs: 1_000, ...(signal && { signal }) } as Parameters<typeof server.core.extractor.extract>[0]);
    const stop = new AbortController();
    const [a, b, given, last] = [add("a"), add("b"), add("given up", stop.signal), add("last")];
    const refused = assert.rejects(given!, /stopped/);
    stop.abort(new Error("stopped"));
    await refused;
    gate.resolve();
    await Promise.all([a, b, last]);
    assert.deepEqual(seen, ["a", "b", "last"]);
  });
});
