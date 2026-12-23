// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { FakeRegistries } from "../../../kernel/test/support/registry.ts";
import { type Reply, handleFor, library, of, registries, startSources } from "./support.ts";

const WORK = { title: "Dense retrieval for open questions", authors: ["Ada Doe"], year: 2020, venue: "Journal of Tests", doi: "10.1000/dense", openalex: { published: true } };

/** Each way in which a server says nothing, although it says something. */
const FAULTS: [name: string, fault: Reply][] = [
  ["429", { status: 429, type: "text/html", body: "slow down" }], ["503", { status: 503, type: "text/html", body: "busy" }], ["an HTML page with status 200", { type: "text/html", body: "<html>sign in</html>" }],
  ["an empty object with status 200", { body: "{}" }], ["a cut JSON", { body: '{"status":"ok","message":{' }], ["a body shorter than it says", { body: "{}", headers: { "content-length": "500" } }],
];
/** What the network itself recognises as no answer never gets into the cache; what only a reader recognises must not be used. */
const cached = (root: string): string[] => { const dir = join(root, ".keraia/index/http"); return existsSync(dir) ? readdirSync(dir).map((name) => (JSON.parse(readFileSync(join(dir, name), "utf8")) as { record: { url: string; outcome: string } }).record.url) : []; };

describe("SRC-03 a throttled registry is not an answer", () => {
  for (const [name, fault] of FAULTS) {
    test(`SRC-03 a registry that answers with ${name} decides nothing, and nothing of it is used later`, async () => {
      const healthy = registries(new FakeRegistries(WORK));
      let broken = /api\.openalex\.org/;
      const server = await startSources({ site: (url) => (broken.test(url) ? fault : healthy(url)) });
      const handle = await handleFor(server, "doi:10.1000/dense");

      // The witness is silent: there is a source, but nobody has confirmed it or can rule out a retraction.
      const first = await server.call("read", { source: handle });
      const verdicts = (code: string) => of(server.events, "check.recorded").filter(({ data }) => data.code === code).map(({ data }) => [data.verdict, "reason" in data && data.reason]);
      assert.deepEqual([verdicts("D-ID"), verdicts("D-RETRACT")], [[["inconclusive", "registry_unavailable"]], [["inconclusive", "registry_unavailable"]]]);
      assert.match(first.content, /identity: not decided, registry_unavailable/);
      if (!/JSON|object/.test(name)) assert.deepEqual(cached(server.root).filter((url) => broken.test(url)), []);

      // It is back. The same read asks it again and now knows.
      broken = /never/;
      server.seams.clock.advance(120_000);
      const before = server.net.requests.length;
      const { content } = await server.call("read", { source: handle });
      assert.ok(server.net.requests.slice(before).some((url) => url.includes("api.openalex.org/works/doi")), "asked again");
      assert.match(content, /identity: pass · retraction: pass/);
    });

    test(`SRC-03 if the registry of a DOI answers with ${name}, nothing is recorded about the work`, async () => {
      const healthy = registries(new FakeRegistries(WORK));
      const server = await startSources({ site: (url) => (/api\.crossref\.org|doi\.org\/10/.test(url) ? fault : healthy(url)) });
      const { content, output } = await server.call("read", { source: await handleFor(server, "doi:10.1000/dense") });
      assert.match(content, /Nobody knows yet .* says nothing about the work/);
      assert.equal(output.status, "undetermined");
      assert.deepEqual([of(server.events, "source.registered"), of(server.events, "check.recorded")], [[], []]);
    });
  }

  for (const [name, body] of [["an empty object", "{}"], ["an empty list", "[]"], ["null", "null"], ["a complaint", JSON.stringify({ error: "Too many requests" })]] as const) {
    test(`SRC-03 ${name} with status 200 from Semantic Scholar is no search without a result`, async () => {
      const healthy = registries(new FakeRegistries(WORK));
      const server = await startSources({
        site: (url) => (url.includes("semanticscholar") ? { body } : healthy(url)),
        config: (config) => ({ ...config, sources: { ...config.sources, registries: ["openalex", "semantic_scholar"] } }),
      });
      const { content, output } = await server.call("search", { query: "quantum gravity soup" });
      assert.match(content, /DID NOT ANSWER: semantic_scholar \(content_type\)/);
      assert.equal(output.handle, undefined);
    });

    test(`SRC-03 ${name} with status 200 does not say that no open copy exists, and the next read finds it`, async () => {
      const { site } = library({ doi: "10.1000/dense" });
      let isBroken = true;
      const server = await startSources({ site: (url) => (isBroken && url.includes("select=id,doi,ids,locations") ? { body } : site(url)) });
      const handle = await handleFor(server, "doi:10.1000/dense");
      const first = await server.call("read", { source: handle });
      assert.match(first.content, /did not answer, so there may be more: try again later/);
      assert.doesNotMatch(first.content, /no open copy exists/);

      isBroken = false;
      await server.call("read", { source: handle });
      assert.deepEqual(of(server.events, "snapshot.stored").map(({ data }) => [data.access, data.degraded]), [["metadata", "unreachable"], ["full_text", undefined]]);
    });
  }

  test("SRC-03 only an answer that there is no such record means that there is none", async () => {
    const server = await startSources({ site: registries(new FakeRegistries(WORK)) });
    const { content, output } = await server.call("read", { source: await handleFor(server, "doi:10.1000/invented") });
    assert.match(content, /do not confirm that .* is a work/);
    assert.equal(output.status, "not_found");
  });

  test("SRC-03 a search names the registries that did not answer and has no handle for a claim of absence", async () => {
    const world = new FakeRegistries(WORK);
    world.down.add("crossref");
    const server = await startSources({ site: registries(world) });
    const partly = await server.call("search", { query: "quantum gravity soup" });
    assert.match(partly.content, /DID NOT ANSWER: crossref \(rate_limited\)/);
    assert.doesNotMatch(partly.content, /crossref knows|q:[0-9a-z]{5}/);
    assert.equal(partly.output.handle, undefined);
    const [searched] = of(server.events, "search.performed");
    assert.deepEqual(searched!.data.results.map(({ registry }) => registry).sort(), ["arxiv", "dblp", "openalex"], "no entry for the one that is silent, and so no zero");
    assert.ok(of(server.events, "handle.issued").every(({ data }) => data.target.kind !== "search"));

    world.down.clear();
    server.seams.clock.advance(120_000);
    const whole = await server.call("search", { query: "quantum gravity soup" });
    assert.match(whole.content, /^q:[0-9a-z]{5} .*crossref knows 0/);
    assert.doesNotMatch(whole.content, /DID NOT ANSWER/);
  });

  test("SRC-03 an old clean answer does not stand for a registry that is silent about a retraction now, and a retraction stays one", async () => {
    const healthy = registries(new FakeRegistries(WORK));
    const retracted = registries(new FakeRegistries({ ...WORK, notices: ["retraction"], openalex: { published: true, retracted: true } }));
    let site = healthy;
    const server = await startSources({ site: (url) => site(url) });
    const handle = await handleFor(server, "doi:10.1000/dense");
    const retraction = () => of(server.events, "check.recorded").filter(({ data }) => data.code === "D-RETRACT").map(({ data }) => ("reason" in data ? `${data.verdict} ${data.reason}` : data.verdict));
    const month = () => { server.seams.clock.advance(31 * 24 * 3_600_000); };
    const read = async () => (await server.call("read", { source: handle })).content;
    assert.match(await read(), /retraction: pass/);
    await read();
    assert.deepEqual(retraction(), ["pass"], "what was decided stands for a while");

    month();
    site = () => ({ status: 429, type: "text/html", body: "slow down" });
    assert.match(await read(), /identity: pass · retraction: not decided, registry_unavailable/);
    await read();
    assert.deepEqual(retraction(), ["pass", "inconclusive registry_unavailable"], "said once");

    site = retracted;
    server.seams.clock.advance(120_000);
    assert.match(await read(), /retraction: FAIL, retracted/);
    month();
    site = () => undefined;
    assert.match(await read(), /retraction: FAIL, retracted/);
    assert.equal(retraction().length, 3);
  });
});
