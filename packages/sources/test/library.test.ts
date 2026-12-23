// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { type Question, deriveEntry, deriveSource, wordsOf } from "@keraia/kernel/registry";
import { type LibraryItem, RegistryClient, disclosures, findInLibrary, scanFolder, settle, withText, zoteroItems } from "../src/index.ts";
import { FakeWeb, type Reply, tempDir } from "./support/net.ts";

const PDF = "%PDF-1.7\nfake";
function folder(files: Record<string, string>): string {
  const dir = tempDir();
  for (const [name, content] of Object.entries(files)) { mkdirSync(join(dir, name, ".."), { recursive: true }); writeFileSync(join(dir, name), content); }
  return dir;
}
const items = (dir: string) => scanFolder(dir).items;
const known = (item: LibraryItem) => [item.from, item.csl.DOI ?? item.csl.archive_location ?? item.csl.title];

describe("a folder of the user's library", () => {
  test("an entry next to the file says what it is", () => {
    const dir = folder({ "a.pdf": PDF, "a.bib": "@article{x, title={A Title}, doi={10.1000/a}}", "sub/b.pdf": PDF + "b", "sub/b.json": JSON.stringify([{ type: "book", title: "B Title" }]) });
    assert.deepEqual(items(dir).map((item) => [item.path.slice(dir.length + 1), ...known(item)]), [["a.pdf", "user", "10.1000/a"], [join("sub", "b.pdf"), "user", "B Title"]]);
  });

  test("an exported collection points at its files", () => {
    const dir = folder({ "library.bib": "@article{x, title={One}, file={Full Text PDF:files/12/one.pdf:application/pdf}}\n@article{y, title={Two}, file={/home/me/Zotero/storage/ABC/two\\_b.pdf}}", "files/12/one.pdf": PDF, "files/13/two_b.pdf": PDF + "2" });
    assert.deepEqual(items(dir).map(known), [["user", "One"], ["user", "Two"]]);
  });

  test("a file name can be an identifier", () => {
    const names = { "1706.03762v7.pdf": "1706.03762v7", "arXiv-2001.00001.pdf": "2001.00001", "10.1000_abc-1.pdf": "10.1000/abc-1", "10.1000%2Fabc.pdf": "10.1000/abc" };
    for (const [name, id] of Object.entries(names)) assert.deepEqual(items(folder({ [name]: PDF })).map(known), [["file_name", id]], name);
    for (const name of ["report 2020.1234.pdf", "10.1000.pdf", "notes.pdf"]) assert.deepEqual(items(folder({ [name]: PDF })).map(known), [["nothing", undefined]], name);
  });

  test("the first page is asked next: the stamp of arXiv, a DOI, or else the title", () => {
    const [item] = items(folder({ "notes.pdf": PDF }));
    const of = (text: string) => known(withText(item!, text));
    assert.deepEqual(of("arXiv:1810.04805v2 [cs.CL] 24 May 2019\nBERT"), ["text", "1810.04805v2"]);
    assert.deepEqual(of("Journal of Things\nhttps://doi.org/10.1000/abc.\nA Title of a Paper"), ["text", "10.1000/abc"]);
    assert.deepEqual(of("Published as a conference paper at ICLR 2020\nA Title of Some Paper\nAnn Author"), ["text", "A Title of Some Paper"]);
    assert.deepEqual(of("a b"), ["nothing", undefined]);
    assert.deepEqual(known(withText({ ...item!, from: "user", csl: { type: "book", title: "Mine" } }, "arXiv:1810.04805v2 [cs.CL]")), ["user", "Mine"], "the user knows better");
  });

  test("links, foreign files and unreadable entries are left out, and said so", () => {
    const dir = folder({ "a.pdf": "not a pdf", "b.pdf": PDF, "b.json": "{", "settings.json": "{", ".hidden/c.pdf": PDF });
    symlinkSync("/etc", join(dir, "link"));
    const { items: found, problems } = scanFolder(dir);
    assert.deepEqual([found.map(({ path }) => path), problems.map(({ path, code }) => [path.slice(dir.length + 1), code])], [[join(dir, "b.pdf")], [["b.json", "invalid_json"], ["a.pdf", "not_a_pdf"]]]);
  });

  test("a folder or a file that may not be opened does not stop the others", { skip: process.getuid?.() === 0 }, () => {
    for (const closed of ["a", "a/x.pdf"]) {
      const dir = folder({ "a/x.pdf": PDF, "b/y.pdf": PDF + "y" });
      chmodSync(join(dir, closed), 0);
      const { items: found, problems } = scanFolder(dir);
      chmodSync(join(dir, closed), 0o700);
      assert.deepEqual([found.length, problems.map(({ path, code }) => [path, code])], [1, [[join(dir, closed), "unreadable"]]]);
    }
  });

  test("what a damaged .bib says is used as far as it can be read, and the damage is told", () => {
    const { items: [found], problems } = scanFolder(folder({ "x.pdf": PDF, "refs.bib": "@article{x, title = {A Title}, file = {x.pdf}, year = }" }));
    assert.deepEqual([found?.csl?.title, problems.map(({ path, code }) => [path.split("/").at(-1), code])], ["A Title", [["refs.bib", "invalid_entry"]]]);
  });

  test("the same file in two places is one item", () => {
    for (const files of [{ "a/1706.03762.pdf": PDF, "b/copy.pdf": PDF }, { "a/copy.pdf": PDF, "b/1706.03762.pdf": PDF }]) assert.deepEqual(items(folder(files)).map(known), [["file_name", "1706.03762"]]);
    assert.deepEqual(items(folder({ "a/mine.pdf": PDF, "a/mine.bib": "@article{x, doi = {10.1000/a}}", "b/1706.03762.pdf": PDF })).map(known), [["user", "10.1000/a"]], "the user knows better than the name of a file");
  });
});

test("before anything is sent, the person sees exactly what and where to", () => {
  const item = (csl: LibraryItem["csl"]): LibraryItem => ({ path: "/x.pdf", sha256: `sha256:${"0".repeat(64)}`, bytes: 1, origin: "library:folder", from: "user", csl });
  const list = disclosures([item({ type: "article", DOI: "10.1000/A", title: "Secret", author: [{ family: "Doe" }] }), item({ type: "book", title: "A Book", author: [{ family: "Roe", given: "R." }] }), item({ type: "document" }), item({ type: "book", author: [{ family: "Poe" }] })]);
  assert.deepEqual(list.map(({ sends }) => sends), [["10.1000/a", "Secret", "Doe"], ["A Book", "Roe"]]);
  assert.deepEqual(disclosures([item({ type: "article-journal", title: "An Article", "container-title": "Nature" }), item({ type: "article-journal", "container-title": "Nature" })]).map(({ sends }) => sends), [["An Article", "Nature"]]);
  assert.ok(list.every(({ to }) => to.length > 0));
});

test("whatever identifying a file sends was in the list before", async () => {
  const about: LibraryItem["csl"][] = [
    { type: "article-journal", title: "Weighing Evidence", author: [{ family: "van der Doe", given: "Ann" }], URL: "https://publisher.example.org/doi/full/10.1000/linked.1?x=2", note: "Compare 10.1000/unpublished, which is not out yet.\nLent by Bob" },
    { type: "article", archive: "arXiv", archive_location: "1706.03762v2", title: "Attention", author: [{ literal: "Some Group" }] },
    { type: "document", DOI: "10.1000/a" }, { type: "book", title: "Notes; see arXiv:2001.00001" },
    { type: "article-journal", title: "A Comparison of the Ways to Weigh Evidence", author: [{ family: "Doe", given: "Ann" }], issued: { "date-parts": [[2015]] }, "container-title": "Journal of Odd Things" },
  ];
  // Registries that know nothing get the most questions.
  const nothing = (url: string): Reply => ({
    type: url.includes("arxiv.org/api") ? "application/atom+xml" : "application/json",
    body: url.includes("api.crossref.org") ? '{"status":"ok","message-type":"work-list","message":{"total-results":0,"items":[]}}' : url.includes("autocomplete") ? '{"meta":{"count":0},"results":[]}'
      : url.includes("dblp") ? '{"result":{"hits":{"@total":"0"}}}' : url.includes("arxiv.org/api") ? "<feed><opensearch:totalResults>0</opensearch:totalResults></feed>" : '{"data":[],"meta":{"total":0}}',
  });
  for (const [csl, reply] of about.flatMap((csl) => [[csl, () => undefined], [csl, nothing]] as const)) {
    const item: LibraryItem = { path: "/x.pdf", sha256: `sha256:${"0".repeat(64)}`, bytes: 1, origin: "library:folder", from: "user", csl };
    const web = new FakeWeb(reply);
    await settle<{ open: Question[] }>(new RegistryClient({ net: web.net, now: web.now, sleep: web.sleep }), [(answers) => deriveEntry(csl, answers), (answers) => deriveSource(csl, answers)]);
    const listed = new Set(wordsOf(disclosures([item])[0]!.sends.join(" ")));
    // What the registries are asked for, without the constant parts of the addresses.
    const sent = web.requests.map(({ url }) => decodeURIComponent(url)).flatMap((url) => /(?:doiRA\/|works\/doi:|filter=doi:|ids=|doi\.org\/(?!doiRA)|query\.title=|title\.search:|\?q=|arXiv\.org:|id_list=)([^?&]*)/.exec(url)?.[1] ?? assert.fail(url));
    assert.ok(sent.length > 0);
    assert.deepEqual(sent.flatMap(wordsOf).filter((word) => !listed.has(word) && !["doi", "arxiv", "10", "48550", "v1", "author", "search", "raw", "name"].includes(word)), [], JSON.stringify(csl));
  }
});

test("a work is found in the library by its IDs, or by title and year", () => {
  const item = (path: string, csl: LibraryItem["csl"]): LibraryItem => ({ path, sha256: `sha256:${"0".repeat(64)}`, bytes: 1, origin: "library:folder", from: "user", csl });
  const all = [item("/a", { type: "article", DOI: "10.1000/a" }), item("/b", { type: "article", archive: "arXiv", archive_location: "1706.03762v7" }), item("/c", { type: "article", title: "The Title of a Work", issued: { "date-parts": [[2020]] } })];
  const find = (ids: Parameters<typeof findInLibrary>[1]["ids"], title?: string, year?: number) => findInLibrary(all, { ids, ...(title && { title }), ...(year && { year }) })?.path;
  assert.deepEqual([find(["doi:10.1000/a"]), find(["doi:10.1000/z", "arxiv:1706.03762"]), find([], "The title of a work.", 2021), find([], "The title of a work", 2015), find([], "Other", 2020)], ["/a", "/b", "/c", undefined, undefined]);
  const editorial = [item("/e", { type: "article", title: "Editorial", author: [{ family: "Doe" }], issued: { "date-parts": [[2020]] } })];
  assert.equal(findInLibrary(editorial, { ids: ["doi:10.1000/other"], title: "Editorial", year: 2020 }), undefined, "every journal has one");
});

describe("Zotero", () => {
  test("items and their files come from the local API, and nothing else is asked", async () => {
    const dir = folder({ "storage/K/paper.pdf": PDF });
    const top = [{ key: "ITEM", data: { key: "ITEM", itemType: "journalArticle" }, csljson: JSON.stringify([{ type: "article-journal", title: "A Paper", DOI: "10.1000/a" }]) }, { key: "BARE", csljson: { type: "book", title: "No file" } }];
    const files = [{ key: "PDF1", data: { key: "PDF1", parentItem: "ITEM", contentType: "application/pdf" } }, { key: "HTML", data: { parentItem: "ITEM", contentType: "text/html" } }];
    const web = new FakeWeb((url) => (url.includes("/items/PDF1/file/view/url") ? { type: "text/plain", body: pathToFileURL(join(dir, "storage/K/paper.pdf")).href } : url.includes("itemType=attachment") ? { body: JSON.stringify(files) } : { body: JSON.stringify(top) }), { resolve: async () => ["127.0.0.1"] });
    const { items: found, problems } = await zoteroItems(web.net);
    assert.deepEqual([found.map((item) => [item.origin, item.path, item.csl.DOI]), problems], [[["library:zotero", join(dir, "storage/K/paper.pdf"), "10.1000/a"]], []]);
    assert.ok(web.requests.every(({ url }) => url.startsWith("http://localhost:23119/api/users/0/")));
    // One attachment that Zotero cannot find, or describes in another way than expected, does not cost the others.
    const three = [{ data: { parentItem: "ITEM", contentType: "application/pdf" }, key: "LOST" }, { data: { parentItem: "ODD", contentType: "application/pdf" }, key: "PDF2" }, ...files];
    const partly = new FakeWeb((url) => (/PDF[12]\/file\/view\/url/.test(url) ? { type: "text/plain", body: pathToFileURL(join(dir, "storage/K/paper.pdf")).href } : url.includes("/file/view/url") ? { status: 404, type: "text/plain", body: "" } : { body: JSON.stringify(url.includes("itemType=attachment") ? three : [...top, { key: "ODD", csljson: "[" }]) }), { resolve: async () => ["127.0.0.1"] });
    const some = await zoteroItems(partly.net);
    assert.deepEqual([some.items.map(({ csl }) => csl.DOI), some.problems.map(({ code }) => code)], [["10.1000/a"], ["zotero_unavailable", "invalid_entry"]]);
  });

  test("when Zotero is closed or its API is off, the reason is told", async () => {
    const web = new FakeWeb(() => ({ status: 403, type: "text/plain", body: "Local API is not enabled" }), { resolve: async () => ["127.0.0.1"] });
    assert.deepEqual((await zoteroItems(web.net)).problems.map(({ code }) => code), ["zotero_unavailable"]);
    const other = new FakeWeb(() => ({ type: "text/html", body: "<html>another program on this port</html>" }), { resolve: async () => ["127.0.0.1"] });
    assert.deepEqual((await zoteroItems(other.net)).problems.map(({ code }) => code), ["zotero_unavailable"]);
  });
});
