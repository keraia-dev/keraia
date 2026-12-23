// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sourceOf, sourcesState } from "@keraia/host/sources";
import { FakeRegistries } from "../../../kernel/test/support/registry.ts";
import { type SourceServer, fakeNet, handleFor, of, openCopies, paper, pdf, registries, sessionStarted, startSources } from "./support.ts";

const OTHER = "01KE0000000000000000000002";
const DOI = "10.1000/dense";
const COPY = "https://repo.example.org/dense.pdf";
const WORK = { title: "Dense retrieval for open questions", authors: ["Ada Doe"], year: 2020, venue: "Journal of Tests", doi: DOI, openalex: { published: true } };
const read = registries(new FakeRegistries(WORK), (url) => (url.includes("select=") && url.includes("openalex") ? openCopies(DOI, COPY) : url === COPY ? pdf(paper(WORK.title)) : undefined));

/** An ID belongs to one living source, whoever recorded what in which order. */
export function assertOneOwner(server: SourceServer): void {
  server.core.journal.read((state) => {
    const sources = state.of(sourcesState);
    const owners = new Map<string, string>();
    for (const [id, { facts }] of sources.sources) {
      if (sourceOf(sources, id)!.id !== id) continue;
      for (const name of [id, ...facts.aliases]) {
        assert.ok(!owners.has(name), `${name} belongs to ${owners.get(name)} and to ${id}`);
        owners.set(name, id);
      }
    }
  });
}

describe("SRC-02 the same source registered twice at once", () => {
  for (const order of [[0, 1], [1, 0]]) {
    test(`SRC-02 two sessions read one work at the same time, and call ${order[0]! + 1} is through first`, async () => {
      const server = await startSources({ site: read });
      await server.core.journal.record((tx) => { tx.append(sessionStarted(tx, OTHER, "other")); });
      const handles = [await handleFor(server, `doi:${DOI}`), await handleFor(server, `doi:${DOI}`, OTHER)];
      // Both have fetched and found no source and no text. Each step waits until both are there.
      const released: string[] = [];
      for (const step of ["read.fetched", "read.extracted"]) {
        const waiting: (() => void)[] = [];
        const wait = (): Promise<void> => new Promise((resolve) => {
          waiting.push(resolve);
          // An instruction counts for one passing, and the second call comes here, too.
          if (waiting.length === 1) server.seams.steps.at(step, wait);
          else for (const at of order) { waiting[at]!(); released.push(step); }
        });
        server.seams.steps.at(step, wait);
      }
      const [a, b] = await Promise.all([server.call("read", { source: handles[0] }), server.call("read", { source: handles[1] }, { session: OTHER })]);
      const events = server.events;
      assert.equal(released.length, 4, "both were in between");
      for (const type of ["source.registered", "snapshot.stored", "snapshot.extracted", "fragments.segmented"] as const) assert.equal(of(events, type).length, 1, type);
      assert.deepEqual(a!.output.fragments.map(({ fragment }: { fragment: string }) => fragment), b!.output.fragments.map(({ fragment }: { fragment: string }) => fragment));
      assertOneOwner(server);
    });
  }

  test("SRC-02 a preprint that turns out to be published becomes one source with the article, and the reader is told", async () => {
    const world = new FakeRegistries({ title: WORK.title, authors: WORK.authors, year: 2019, arxiv: "1901.00001" });
    const server = await startSources({ site: registries(world) });
    const handle = await handleFor(server, "arxiv:1901.00001");
    assert.equal((await server.call("read", { source: handle })).output.source, "arxiv:1901.00001");

    // The article appears, and the registries are asked again after a month.
    world.works.splice(0, 1, { ...WORK, arxiv: "1901.00001", publishedDoi: DOI });
    server.seams.clock.advance(31 * 24 * 3_600_000);
    const again = await server.call("read", { source: handle });
    assert.deepEqual(of(server.events, "source.merged").map(({ data }) => [data.from, data.into, data.reason]), [["arxiv:1901.00001", `doi:${DOI}`, "published_version"]]);
    assert.equal(again.output.source, `doi:${DOI}`);
    assert.match(again.content, /was registered as arxiv:1901\.00001\. It is the same work as doi:10\.1000\/dense/);
    assertOneOwner(server);
  });

  test("SRC-02 a source merged between the look and the record gets the text under its surviving name", async () => {
    const server = await startSources({ net: fakeNet(read) });
    const handle = await handleFor(server, `doi:${DOI}`);
    const step = server.seams.steps.hold("read.fetched");
    const reading = server.call("read", { source: handle });
    await step.reached;
    await server.core.journal.record((tx) => {
      const { facts } = tx.of(sourcesState).sources.get(`doi:${DOI}`)!;
      tx.append(
        { type: "source.registered", actor: { kind: "kernel", version: "test" }, doc: null, data: { ...facts, source: "doi:10.1000/better", aliases: [`doi:${DOI}`] } },
        { type: "source.merged", actor: { kind: "kernel", version: "test" }, doc: null, data: { from: `doi:${DOI}`, into: "doi:10.1000/better", reason: "duplicate", responses: [] } },
      );
    });
    step.release();
    const { output, content } = await reading;
    assert.equal(output.source, "doi:10.1000/better");
    assert.match(content, /It is the same work as doi:10\.1000\/better/);
    assert.equal(of(server.events, "snapshot.stored")[0]!.data.source, "doi:10.1000/better");
  });
});
