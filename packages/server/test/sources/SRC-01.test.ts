// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sourcesState } from "@keraia/host/sources";
import type { LedgerEvent, ProjectConfig } from "@keraia/schema";
import { FakeRegistries } from "../../../kernel/test/support/registry.ts";
import { answer, scriptedModels } from "./models.ts";
import { type SourceServer, crashed, fakeExtractor, handleFor, library, of, openCopies, paper, pdf, planned, registries, startSources } from "./support.ts";

const DOI = "10.1000/dense";
const COPY = "https://repo.example.org/dense.pdf";
const WORK = { title: "Dense retrieval for open questions", authors: ["Ada Doe"], year: 2020, venue: "Journal of Tests", doi: DOI, openalex: { published: true } };
const TEXT = paper(WORK.title, ...Array.from({ length: 200 }, (_, i) => `Finding ${i} says that the retriever improves recall by ${i}% on the public questions of that year, which is more than the baseline had reached.`));
const site = registries(new FakeRegistries(WORK), (url) => (url.includes("select=") && url.includes("openalex") ? openCopies(DOI, COPY) : url === COPY ? pdf(TEXT) : undefined));
const picks = () => scriptedModels({ extractor: Array.from({ length: 9 }, () => answer({ cards: [{ passage: 5, gist: "Recall rises." }] })) });
const withModel = { config: (config: ProjectConfig) => ({ ...config, roles: { ...config.roles, extractor: "extractor" } }) };

/** The state of the source without what differs from one run to the next. */
function shape(server: SourceServer): unknown {
  return server.core.journal.read((state) => {
    const { sources, texts, failures } = state.of(sourcesState);
    return {
      sources: [...sources].map(([id, { facts: { aliases, cslOrigin }, copies }]) => [id, aliases, cslOrigin, copies.map(({ facts, fragments }) => [facts.content.sha256, facts.access, facts.origin, fragments?.map(({ start, end, exactHash }) => [start, end, exactHash])])]),
      texts: [...texts.keys()], failures: [...failures.keys()],
    };
  });
}
const twice = (events: readonly LedgerEvent[]): void => {
  const texts = of(events, "snapshot.extracted").map(({ data }) => data.snapshot);
  const tables = of(events, "fragments.segmented").map(({ data }) => `${data.text} ${data.segmenter}`);
  for (const list of [texts, tables, of(events, "snapshot.stored").map(({ data }) => data.content.sha256), of(events, "source.registered").map(({ data }) => data.source)]) assert.equal(new Set(list).size, list.length, "recorded twice");
};

describe("SRC-01 a read stops halfway", () => {
  test("SRC-01 whichever step a read was cut off at, the next one finishes it and does nothing twice", async () => {
    const whole = await startSources({ site, models: picks(), ...withModel });
    await whole.core.journal.record((tx) => { tx.append(...planned("Does it help?")); });
    const handle = await handleFor(whole, `doi:${DOI}`);
    const images: string[] = [crashed(whole.root)];
    whole.core.journal.follow(() => { images.push(crashed(whole.root)); });
    const first = await whole.call("read", { source: handle });
    assert.match(first.content, /gist: "Recall rises\."/);
    const wanted = shape(whole);
    twice(whole.events);
    // Registered, stored, cut into passages, two halves of the call to the extractor, shown.
    assert.ok(images.length >= 6, `${images.length} steps`);

    for (const [i, root] of images.entries()) {
      const server = await startSources({ root, site, models: picks(), ...withModel });
      const before = server.events;
      const { content } = await server.call("read", { source: handle });
      assert.deepEqual(shape(server), wanted, `cut off after step ${i}`);
      twice(server.events);
      if (of(before, "snapshot.stored").length > 0) assert.equal(server.net.count(COPY), 0, "not downloaded again");
      if (of(before, "fragments.segmented").length > 0) assert.equal(server.extractor.asked.length, 0, "not extracted again");
      assert.match(content, /read: full text/);
      // Every handle that was ever issued means what it meant.
      for (const event of of(before, "handle.issued")) assert.deepEqual(of(server.events, "handle.issued").find(({ data }) => data.handle === event.data.handle)!.data.target, event.data.target);
      await server.stop();
    }
  });

  test("SRC-01 bytes without a text do not count as a full text", async () => {
    const held = await startSources({ site });
    const handle = await handleFor(held, `doi:${DOI}`);
    const step = held.seams.steps.hold("read.stored");
    const reading = held.call("read", { source: handle });
    await step.reached;
    const root = crashed(held.root);
    step.release();
    await reading;

    // Nothing can extract it now, and nothing else can be fetched.
    const server = await startSources({ root, site: () => undefined, extractor: fakeExtractor(() => ({ ok: false, reason: "worker_unavailable" })) });
    const { content, output } = await server.call("read", { source: handle });
    assert.equal(output.access, "metadata");
    assert.doesNotMatch(content, /read: full text/);
    // When the workers are back the bytes are there.
    await server.stop();
    const later = await startSources({ root, site: () => undefined });
    assert.equal((await later.call("read", { source: handle })).output.access, "full_text");
    assert.equal(later.net.count(COPY), 0);
  });

  test("SRC-01 the same bytes under two works are one text, which is extracted once and belongs to the work it is", async () => {
    const body = `%PDF-1.7\n${paper("Dense retrieval for open questions first")}`;
    const { site: shelves, papers } = library({ doi: "10.1000/first", body }, { doi: "10.1000/second", title: "Soups and other warm meals for long winters", body });
    const server = await startSources({ site: shelves });
    const access: string[] = [];
    for (const { doi } of papers) access.push((await server.call("read", { source: await handleFor(server, `doi:${doi}`) })).output.access as string);
    assert.deepEqual(access, ["full_text", "metadata"]);
    assert.equal(server.extractor.asked.length, 1);
    assert.equal(of(server.events, "snapshot.extracted").filter(({ data }) => data.outcome === "ok" && data.extractor.name === "fake").length, 1);
  });
});
