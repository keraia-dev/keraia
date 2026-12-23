// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createExtractor } from "../../src/outside/extractor.ts";
import { of, handleFor, library, startSources } from "./support.ts";
import { badWorkers } from "./workers.ts";

const extracting = async () => {
  const workers = badWorkers();
  const server = await startSources({ realExtractor: (around) => createExtractor(around, workers.start) });
  return { workers, run: async (what: string) => { const said = await server.core.extractor.extract({ format: "pdf", bytes: new TextEncoder().encode(what), deadlineMs: 60_000 }); return said.ok ? "ok" : said.reason; } };
};

describe("SRC-07 a worker writes too much", () => {
  test("SRC-07 a line without an end is cut off with a reason and bounded memory, and the next file is read", async () => {
    const { run, workers } = await extracting();
    assert.equal(await run("echo"), "ok");
    Bun.gc(true);
    const before = process.memoryUsage().rss;
    // This one writes until somebody ends it: without a limit it would fill the memory or run into the deadline.
    assert.equal(await run("an endless line"), "invalid_output");
    const grown = (process.memoryUsage().rss - before) / 2 ** 20;
    assert.ok(grown < 250, `${grown.toFixed()} MiB more for a line that may have 32`);
    assert.equal(await run("echo"), "ok");
    assert.equal(workers.starts(), 2, "the one that wrote too much is gone");
  });

  test("SRC-07 a flood on stderr does not block a worker, and half a line is not an answer", async () => {
    const { run } = await extracting();
    assert.equal(await run("write a lot to stderr and die"), "crashed");
    assert.equal(await run("die halfway through a line"), "crashed");
    assert.equal(await run("echo"), "ok");
  });

  test("SRC-07 the source of such a file has no full text, and the reason is recorded once", async () => {
    const { site, papers: [paper] } = library({ doi: "10.1000/flood", body: "%PDF-1.7 no JSON" });
    const workers = badWorkers();
    const server = await startSources({ site, realExtractor: (around) => createExtractor(around, async () => {
      const real = (await workers.start())!;
      return { ...real, workers: { ...real.workers, extract: (input) => real.workers.extract({ ...input, bytes: new TextEncoder().encode("an endless line") }) } };
    }) });
    const { output } = await server.call("read", { source: await handleFor(server, `doi:${paper!.doi}`) });
    assert.equal(output.access, "metadata");
    assert.deepEqual(of(server.events, "snapshot.extracted").filter(({ data }) => data.outcome === "failed").map(({ data }) => "reason" in data && data.reason), ["invalid_output"]);
  });
});
