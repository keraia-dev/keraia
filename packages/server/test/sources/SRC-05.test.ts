// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createExtractor } from "../../src/outside/extractor.ts";
import { type FakeExtractor, crashed, fakeExtractor, handleFor, library, of, startSources } from "./support.ts";
import { badWorkers } from "./workers.ts";

const { site, papers: [bad, good] } = library({ doi: "10.1000/bad" }, { doi: "10.1000/good" });
const poisoned = (): FakeExtractor => fakeExtractor(({ bytes }) => (new TextDecoder().decode(bytes).includes(bad!.title) ? { ok: false, reason: "out_of_memory" } : undefined));
const failed = (events: Parameters<typeof of>[0]) => of(events, "snapshot.extracted").filter(({ data }) => data.outcome === "failed").map(({ data }) => data);

describe("SRC-05 a document that eats memory or time", () => {
  for (const reason of ["out_of_memory", "timeout", "crashed", "invalid_output"] as const) {
    test(`SRC-05 a full text that ended with ${reason} is recorded once and not tried again, also not after a restart`, async () => {
      const extractor = fakeExtractor(({ format }) => (format === "pdf" ? { ok: false, reason } : undefined));
      const first = await startSources({ site, extractor });
      const handle = await handleFor(first, `doi:${bad!.doi}`);
      const { output, content } = await first.call("read", { source: handle });
      assert.equal(output.access, "metadata", "what is left is a source all the same");
      assert.doesNotMatch(content, /read: full text/);
      await first.call("read", { source: handle });
      await first.stop();

      const again = await startSources({ root: first.root, site, extractor });
      await again.call("read", { source: handle });
      assert.equal(extractor.asked.length, 1, "one try in all");
      const [record, ...others] = failed(again.events);
      assert.deepEqual([record!.outcome, "reason" in record! && record.reason, others.length], ["failed", reason, 0]);
      assert.equal(again.net.count(bad!.url), 0, "and not downloaded again");
      await again.stop();

      // Another version of the extractor may be better at it.
      extractor.version = "2";
      const upgraded = await startSources({ root: first.root, site, extractor });
      await upgraded.call("read", { source: handle });
      await upgraded.call("read", { source: handle });
      assert.equal(extractor.asked.length, 2, "one try with each version");
    });
  }

  test("SRC-05 the document after a poisoned one is read", async () => {
    const server = await startSources({ site, extractor: poisoned() });
    const [a, b] = await Promise.all([bad!, good!].map(async ({ doi }) => (await server.call("read", { source: await handleFor(server, `doi:${doi}`) })).output.access as string));
    assert.deepEqual([a, b], ["metadata", "full_text"]);
  });

  test("SRC-05 a file that ends its worker leaves the next file a new worker", async () => {
    const [dies, lives] = library({ doi: "10.1000/dies", body: "die" }, { doi: "10.1000/lives", body: "echo" }).papers;
    const workers = badWorkers();
    const server = await startSources({ site: library({ doi: dies!.doi, body: "die" }, { doi: lives!.doi, body: "echo" }).site, realExtractor: (around) => createExtractor(around, workers.start) });
    const run = (what: string) => server.passing(server.core.extractor.extract({ format: "pdf", bytes: new TextEncoder().encode(what), deadlineMs: 20_000 }));
    assert.deepEqual([(await run("die") as { reason?: string }).reason, (await run("echo")).ok, workers.starts()], ["crashed", true, 2]);
  });

  test("SRC-05 a file that was being read at two crashes of the server is not read at a third start", async () => {
    // Nothing is in the ledger about a try that the server did not survive, so the note about it lies next to the index.
    const never = badWorkers();
    let tries = 0;
    const silent: typeof never.start = async () => ({ version: "1", workers: { extract: () => { tries++; return new Promise<never>(() => {}); }, close: async () => {} } });
    let root: string | undefined;
    let handle = "";
    for (let start = 1; start <= 2; start++) {
      const server = await startSources({ ...(root !== undefined && { root }), site, realExtractor: (around) => createExtractor(around, silent) });
      handle = await handleFor(server, `doi:${bad!.doi}`);
      const reading = server.call("read", { source: handle });
      reading.catch(() => {});
      const patience = performance.now() + 20_000;
      while (tries < start && performance.now() < patience) await new Promise((resolve) => { setTimeout(resolve, 2); });
      assert.equal(tries, start);
      root = crashed(server.root);
    }
    const third = await startSources({ root: root!, site, realExtractor: (around) => createExtractor(around, silent) });
    const { output } = await third.call("read", { source: handle });
    assert.equal(output.access, "metadata");
    assert.equal(tries, 2, "not a third time");
    assert.deepEqual(failed(third.events).map((data) => "reason" in data && data.reason), ["crashed"]);
  });
});
