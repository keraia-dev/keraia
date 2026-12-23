// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sourceOf, sourcesState } from "@keraia/host/sources";
import { register } from "../../../host/src/tools/sources/register.ts";
import { Answers, claimedWork, cslItem, deriveRetraction, readAnswer } from "@keraia/kernel/registry";
import type { EventData } from "@keraia/schema";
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

/** Every result about a retraction, each as the verifiers derive it again: with the names the work had at that place, from the answers of the result alone. */
async function retractions(server: SourceServer) {
  const [names, found] = [new Map<string, EventData<"source.registered">>(), [] as { source: string; verdict: string; reason?: string; flags: readonly string[] }[]];
  for (const { type, data } of server.events) {
    if (type === "source.registered") names.set(data.source, data);
    if (type !== "check.recorded" || data.code !== "D-RETRACT" || !("source" in data.target)) continue;
    const { source, aliases, csl } = names.get(data.target.source)!;
    const claim = claimedWork(cslItem(JSON.parse(new TextDecoder().decode(await server.core.blobs.read(csl)))));
    const answers = new Answers();
    for (const response of data.responses ?? []) {
      const answer = readAnswer(response, "body" in response.fetch && response.fetch.body ? await server.core.blobs.read(response.fetch.body) : undefined);
      if (answer) answers.add(answer);
    }
    const again = deriveRetraction(source, aliases, answers, claim);
    const said = { verdict: data.verdict, ...("reason" in data && { reason: data.reason }), flags: data.flags };
    assert.deepEqual(again.open, [], `${source}: a name was not asked about`);
    assert.deepEqual({ verdict: again.verdict, ...(again.reason && { reason: again.reason }), flags: again.flags }, said);
    found.push({ source, ...said });
  }
  return found;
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

  describe("a preprint that only arXiv links to the article", () => {
    const PREPRINT = "1901.00001";
    const ARTICLE = `doi:${DOI}` as const;
    const start = async (withdrawn: boolean) => {
      const world = new FakeRegistries(WORK, { title: WORK.title, authors: WORK.authors, year: 2019, arxiv: PREPRINT, publishedDoi: DOI, withdrawn });
      const seen = { offline: false };
      const site = registries(world, (url) => (url.includes("select=") && url.includes("openalex") ? openCopies(DOI, COPY) : url === COPY ? pdf(paper(WORK.title)) : undefined));
      const server = await startSources({ site: (url) => (seen.offline ? undefined : site(url)) });
      const handles = { article: await handleFor(server, ARTICLE), preprint: await handleFor(server, `arxiv:${PREPRINT}`) };
      return { server, seen, read: async (which: keyof typeof handles) => server.call("read", { source: handles[which] }) };
    };

    for (const order of [["article", "preprint"], ["preprint", "article"]] as const) {
      test(`SRC-02 is asked about as soon as it is a name of the work, the ${order[0]} first`, async () => {
        const { server, read } = await start(true);
        for (const which of order) await read(which);
        const last = (await retractions(server)).at(-1);
        assert.deepEqual(last, { source: ARTICLE, verdict: "pass", flags: ["other_version_retracted"] }, "the notice is on record, and not only after a month");
        assertOneOwner(server);
      });
    }

    test("SRC-02 changes nothing if nobody has withdrawn it, and nobody asks once more", async () => {
      const { server, read } = await start(false);
      for (const which of ["article", "preprint"] as const) await read(which);
      assert.deepEqual((await retractions(server)).map(({ verdict, flags }) => [verdict, flags]), [["pass", []], ["pass", []]]);
      const before = server.events.length;
      await read("article");
      assert.deepEqual(of(server.events.slice(before), "check.recorded"), []);
    });

    test("SRC-02 is still a name of the work when the registries are asked about the article again after a month", async () => {
      const { server, read } = await start(true);
      for (const which of ["article", "preprint", "article"] as const) { await read(which); server.seams.clock.advance(31 * 24 * 3_600_000); }
      const found = await retractions(server);
      assert.equal(found.length, 3);
      assert.deepEqual(found.at(-1)!.flags, ["other_version_retracted"], "the article alone says nothing of it");
    });

    test("SRC-02 and if the registries are silent by then, that is recorded as the verifiers derive it", async () => {
      const { server, seen, read } = await start(true);
      for (const which of ["article", "preprint"] as const) await read(which);
      server.seams.clock.advance(31 * 24 * 3_600_000);
      seen.offline = true;
      await read("article");
      const found = await retractions(server);
      assert.deepEqual([found.length, found.at(-1)!.verdict, found.at(-1)!.reason], [3, "inconclusive", "registry_unavailable"]);
    });
  });

  for (const [what, withdrawn, down] of [["was withdrawn", true, []], ["cannot be asked about", false, ["datacite", "arxiv"]]] as const) {
    test(`SRC-02 of two articles that name one preprint which ${what} the second is asked about under the names it gets`, async () => {
      const first = { ...WORK, preprints: ["10.48550/arxiv.1901.00001"] };
      const second = { ...first, doi: "10.1000/longer", title: `${WORK.title}, extended` };
      const world = new FakeRegistries(first, second, { title: WORK.title, authors: WORK.authors, year: 2019, arxiv: "1901.00001", withdrawn });
      const server = await startSources({ site: registries(world) });
      await server.call("read", { source: await handleFor(server, `doi:${DOI}`) });
      for (const name of down) world.down.add(name);
      await server.call("read", { source: await handleFor(server, `doi:${second.doi}`) });
      const names = of(server.events, "source.registered").map(({ data }) => [data.source, data.aliases.includes("arxiv:1901.00001")]);
      assert.deepEqual(names, [[`doi:${DOI}`, true], [`doi:${second.doi}`, false]]);
      assert.deepEqual((await retractions(server)).map(({ source, verdict }) => [source, verdict]), [[`doi:${DOI}`, "pass"], [`doi:${second.doi}`, "pass"]]);
      assertOneOwner(server);
    });
  }

  test("SRC-02 a work takes over every name of a source that turns out to be the same one", async () => {
    const server = await startSources({ net: fakeNet(read) });
    await server.call("read", { source: await handleFor(server, `doi:${DOI}`) });
    const { facts } = server.core.journal.read((state) => state.of(sourcesState).sources.get(`doi:${DOI}`)!);
    const described = (source: `doi:${string}`, aliases: `doi:${string}`[]) => ({ at: server.seams.clock.now(), facts: { ...facts, source, aliases }, asked: aliases, checks: [] });
    await server.core.journal.record((tx) => register(tx, described("doi:10.1000/draft", ["doi:10.48550/arxiv.1901.00001"])));
    const { value } = await server.core.journal.record((tx) => register(tx, described("doi:10.1000/final", ["doi:10.1000/draft"])));
    assert.deepEqual([value.id, value.merged, value.isNew], ["doi:10.1000/final", ["doi:10.1000/draft"], false]);
    assert.deepEqual(of(server.events, "source.registered").at(-1)!.data.aliases, ["doi:10.1000/draft", "doi:10.48550/arxiv.1901.00001"]);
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
