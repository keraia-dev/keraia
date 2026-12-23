// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type SourceServer, crashed, handleFor, paper, pdf, registries, openCopies, saysNo, startSources } from "./support.ts";
import { FakeRegistries } from "../../../kernel/test/support/registry.ts";

const WORK = { title: "Dense retrieval for open questions", authors: ["Ada Doe"], year: 2020, venue: "Journal of Tests", doi: "10.1000/dense", openalex: { published: true } };
const COPY = "https://repo.example.org/dense.pdf";
const LAST = "The zebrafish passage stands at the very end of this long text, after everything else that the authors had to say about their experiments and their data.";
const TEXT = paper(WORK.title, ...Array.from({ length: 700 }, (_, i) => `Finding ${i} says that the retriever improves recall by ${i}% on the public questions of that year, which is more than the baseline had reached.`)) + `\n\n${LAST}`;
const site = registries(new FakeRegistries(WORK), (url) => (url.includes("select=") && url.includes("openalex") ? openCopies(WORK.doi, COPY) : url === COPY ? pdf(TEXT) : undefined));

/** A project in which the text was read, after a start: the index is not there yet. */
async function afterStart(): Promise<{ server: SourceServer; handle: string }> {
  const first = await startSources({ site });
  const handle = await handleFor(first, `doi:${WORK.doi}`);
  await first.call("read", { source: handle });
  const root = crashed(first.root);
  rmSync(join(root, ".keraia/index"), { recursive: true, force: true });
  return { server: await startSources({ root, site }), handle };
}
/** Holds the index before its n-th slice. */
function holdSlice(server: SourceServer, n: number): { reached: Promise<void>; release(): void } {
  const [reached, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let count = 0;
  const pass = (): Promise<void> | void => {
    if (++count === n) { reached.resolve(); return released.promise; }
    server.seams.steps.at("index.slice", pass);
  };
  server.seams.steps.at("index.slice", pass);
  return { reached: reached.promise, release: () => released.resolve() };
}

describe("SRC-09 the full-text index is made again", () => {
  test("SRC-09 while passages are missing from it a search of everything fails with the progress, and does not say that there is nothing", async () => {
    const { server, handle } = await afterStart();
    const step = holdSlice(server, 4);
    const asked = assert.rejects(server.call("find", { query: "zebrafish" }), saysNo("timeout", /still being made: 300 of 3\d\d passages .* does not mean that there are no matches/));
    await step.reached;
    await asked;

    // The sources that somebody names are searched without it.
    const named = await server.call("find", { query: "zebrafish", sources: [handle] });
    assert.match(named.content, /1 passages, .*[\s\S]*zebrafish passage/);

    step.release();
    const whole = await server.call("find", { query: "zebrafish" });
    assert.match(whole.content, /in all 3\d\d passages[\s\S]*zebrafish passage/);
    assert.deepEqual(whole.output.passages, named.output.passages);
    assert.match((await server.call("find", { query: "unicorn" })).content, /No passage has any of these words, in all 3\d\d passages/);
  });

  test("SRC-09 nothing of the index is on the disk, so garbage there changes nothing", async () => {
    const { server, handle } = await afterStart();
    const before = await server.call("find", { query: "zebrafish recall 17" });
    await server.stop();
    const root = crashed(server.root);
    rmSync(join(root, ".keraia/index"), { recursive: true, force: true });
    mkdirSync(join(root, ".keraia/index"), { recursive: true });
    for (const name of ["passages.sqlite", "fts.db", "head"]) writeFileSync(join(root, ".keraia/index", name), "garbage");
    const again = await startSources({ root, site });
    const after = await again.call("find", { query: "zebrafish recall 17" });
    assert.equal(after.content, before.content);
    assert.match(handle, /^s:/);
  });

  test("SRC-09 what is read later is found, too", async () => {
    const { server } = await afterStart();
    await server.call("find", { query: "zebrafish" });
    const page = "https://notes.example.org/page";
      const other = await startSources({ root: crashed(server.root), site: (url) => (url === page ? { type: "text/html", body: `<p>${"The axolotl grows its legs again, says this page about animals. ".repeat(6)}</p>` } : site(url)) });
    await other.call("find", { query: "zebrafish" });
    await other.call("web_read", { source: await handleFor(other, `url:${page}`) });
    assert.match((await other.call("find", { query: "axolotl legs" })).content, /The axolotl grows its legs again/);
  });
});
