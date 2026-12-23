// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { sha256 } from "@keraia/kernel/core";
import type { Sha256 } from "@keraia/schema";
import { FakeRegistries } from "../../../kernel/test/support/registry.ts";
import { newProject } from "../support/project.ts";
import { SESSION, type SourceServer, fakeExtractor, library, of, paper, registries, startSources } from "./support.ts";

const { site, papers: [known, other] } = library({ doi: "10.1000/known" }, { doi: "10.1000/other" });
const file = (root: string, name: string, text: string): void => { mkdirSync(join(root, "library"), { recursive: true }); writeFileSync(join(root, "library", name), `%PDF-1.7\n${text}`); };
/** A file that is what its name says, one whose name is that of another work, and one that says nothing. */
function shelf(): string {
  const root = newProject();
  file(root, "10.1000_known.pdf", paper(known!.title));
  file(root, "10.1000_other.pdf", paper("A cookbook of soups and other warm meals for the winter"));
  file(root, "scan.pdf", "1 2 3 ".repeat(100));
  return root;
}
const start = async (server: SourceServer, consent?: Sha256) => (await server.client.call("importLibrary", { body: { from: "folder", ...(consent !== undefined && { consent }) } }));
const run = async (server: SourceServer, consent?: Sha256) => server.finished((await start(server, consent)).ok().job.job);

describe("importLibrary", () => {
  test("nothing leaves the machine before the person has agreed to the list, and then nothing else does", async () => {
    const server = await startSources({ root: shelf(), site });
    const first = await run(server);
    assert.deepEqual([first.imported, first.refused, server.net.requests], [3, [], []]);
    assert.ok(first.sources.every((id) => id.startsWith("file:sha256:")));
    assert.deepEqual(new Set(first.outbound.items.map(({ path, kind, value }) => `${path} ${kind} ${value}`)), new Set(["library/10.1000_known.pdf doi 10.1000/known", "library/10.1000_other.pdf doi 10.1000/other"]));
    assert.deepEqual(new Set(of(server.events, "check.recorded").filter(({ data }) => data.code === "D-ID" || data.code === "D-RETRACT").map(({ data }) => [data.verdict, "reason" in data && data.reason].join(" "))), new Set(["inconclusive offline"]));

    (await start(server, sha256("another list"))).refused("consent_changed");
    const second = await run(server, first.outbound.consent);
    const [decision] = of(server.events, "human.decided");
    assert.equal(decision!.actor.kind, "human");
    assert.deepEqual("files" in decision!.data && decision!.data.files, 2);
    const allowed = new Set(first.outbound.items.map(({ value }) => encodeURIComponent(value)));
    for (const url of server.net.requests) assert.ok([...allowed].some((value) => url.includes(value) || url.includes(decodeURIComponent(value))), `${url} was not in the list`);

    // The file that is what it says has become the work; the other one has not, whatever its name.
    assert.ok(second.sources.includes("doi:10.1000/known") && !second.sources.includes("doi:10.1000/other"), JSON.stringify(second.sources));
    assert.deepEqual(of(server.events, "source.merged").map(({ data }) => data.into), ["doi:10.1000/known"]);
    assert.ok(of(server.events, "check.recorded").some(({ data }) => data.code === "D-ID" && "reason" in data && data.reason === "ambiguous_match"));
    assert.equal(other!.doi, "10.1000/other");
  });

  test("a list that has changed since is not agreed to", async () => {
    const root = shelf();
    const server = await startSources({ root, site });
    const { outbound } = await run(server);
    file(root, "10.1000_third.pdf", paper("Another study that was not there before"));
    const refused = (await start(server, outbound.consent)).refused("consent_changed");
    assert.match(JSON.stringify(refused.details), /sha256:/);
    assert.equal(server.net.requests.length, 0);
    assert.equal(of(server.events, "human.decided").length, 0);
  });

  test("a file that the agent has made is refused, and nobody is asked about it", async () => {
    const root = shelf();
    const server = await startSources({ root, site });
    const forged = `%PDF-1.7\n${paper("A study that the agent has written itself")}`;
    const blob = await server.core.blobs.store(forged, { class: "work" });
    await server.core.journal.record((tx) => { tx.append({ type: "workspace.written", session: SESSION, actor: { kind: "kernel", version: "test" }, data: { path: "study.pdf", before: null, blob, by: "ws_write" } }); });
    writeFileSync(join(root, "library/10.1000_forged.pdf"), forged);
    const first = await run(server);
    assert.deepEqual([first.imported, first.refused], [3, [{ path: "library/10.1000_forged.pdf", reason: "agent_file" }]]);
    assert.ok(!JSON.stringify(first.outbound).includes("forged"));
    const second = await run(server, first.outbound.consent);
    assert.deepEqual([second.imported, second.refused.length, second.outbound.items], [0, 1, []], "nothing is left to ask");
    assert.ok(!server.net.requests.some((url) => url.includes("forged")));
    assert.ok(!of(server.events, "source.registered").some(({ data }) => data.source === `file:${sha256(forged)}`));
  });

  test("a repeated request with consent names the job of the first, and equal imports are one job", async () => {
    const server = await startSources({ root: shelf(), site });
    const { outbound } = await run(server);
    const body = { from: "folder" as const, consent: outbound.consent };
    const first = (await server.client.call("importLibrary", { body, key: "01KE00000000000000000000K2" })).ok();
    const repeated = (await server.client.call("importLibrary", { body, key: "01KE00000000000000000000K2" })).ok();
    assert.equal(repeated.job.job, first.job.job);
    await server.finished(first.job.job);
    assert.equal(of(server.events, "human.decided").length, 1);
  });

  test("only folders of the configured library are read", async () => {
    const root = shelf();
    mkdirSync(join(root, "library/sub"));
    mkdirSync(join(root, "private"));
    symlinkSync(join(root, "private"), join(root, "library/link"));
    const server = await startSources({ root, site });
    const ask = (path: string) => server.client.call("importLibrary", { body: { from: "folder", path } });
    for (const path of ["private", "library/../private", "library/link", ".keraia", "library/nothing", "/etc", "library/scan.pdf"]) (await ask(path)).refused("path_refused");
    const { job } = (await ask("library/sub")).ok();
    assert.equal((await server.finished(job.job)).imported, 0);
    (await server.client.call("importLibrary", { body: { from: "zotero" } })).refused("not_configured");
  });

  test("a file whose entry describes another work stays, under its own name", async () => {
    const root = newProject();
    file(root, "soup.pdf", paper("A cookbook of soups and other warm meals for the winter"));
    writeFileSync(join(root, "library/soup.bib"), "@article{x, title={Dense retrieval for open questions in medicine}, author={Doe, Ada}, year={2020}, file={:soup.pdf:PDF}}");
    const server = await startSources({ root, site });
    const report = await run(server);
    assert.deepEqual([report.imported, report.refused], [1, []]);
    const names = await Promise.all(of(server.events, "source.registered").map(async ({ data }) => (JSON.parse(new TextDecoder().decode(await server.core.blobs.read(data.csl))) as { title: string }).title));
    assert.deepEqual(names, ["Dense retrieval for open questions in medicine", "soup.pdf"]);
  });

  for (const [what, title, year] of [["whose entry has a wrong year", known!.title, 2011], ["in which there is something else", "A cookbook of soups and other warm meals for the winter", 2020]] as const) {
    test(`a file ${what} stays one that nobody knows, and shows that the work of its entry was retracted`, async () => {
      const [root, world] = [newProject(), new FakeRegistries({ title: known!.title, authors: ["Ada Doe"], year: 2020, venue: "Journal of Tests", doi: "10.1000/known", openalex: { published: true, retracted: true }, notices: ["retraction"] })];
      file(root, "mine.pdf", paper(title));
      writeFileSync(join(root, "library/mine.bib"), `@article{x, title={${known!.title}}, author={Doe, Ada}, year={${year}}, doi={10.1000/known}, file={:mine.pdf:PDF}}`);
      const server = await startSources({ root, site: registries(world) });
      const { outbound } = await run(server);
      await run(server, outbound.consent);
      assert.deepEqual(of(server.events, "source.merged"), []);
      const last = (code: string) => of(server.events, "check.recorded").findLast(({ data }) => data.code === code)!.data;
      assert.deepEqual([last("D-ID").verdict, last("D-RETRACT").verdict, last("D-RETRACT").flags], ["inconclusive", "inconclusive", ["other_version_retracted"]]);
    });
  }

  test("SRC-08 a file that is larger than the limit or cannot be read costs neither memory nor the import", async () => {
    const root = shelf();
    const server = await startSources({ root, site, extractor: fakeExtractor(({ bytes }) => (bytes.length < 700 ? { ok: false, reason: "too_large" } : undefined)) });
    const { refused, imported } = await run(server);
    assert.deepEqual([imported, refused], [2, [{ path: "library/scan.pdf", reason: "too_large" }]]);
  });
});
