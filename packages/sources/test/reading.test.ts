// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sha256 } from "@keraia/kernel/core";
import { EVENTS, type SourceId, assertValid } from "@keraia/schema";
import { type ReadText, RegistryClient, readingChain, spdxOf } from "../src/index.ts";
import { FakeWeb, type Reply } from "./support/net.ts";

const PDF: Reply = { type: "application/pdf", body: "%PDF-1.7 a paper" };
const HTML: Reply = { type: "text/html; charset=utf-8", body: "<!DOCTYPE html><html><article class='ltx_document'>text</article></html>" };
const json = (value: unknown): Reply => ({ body: JSON.stringify(value) });
const POLICY = ["CC-BY-4.0", "CC-BY-SA-4.0", "CC-BY-3.0", "CC0-1.0", "public-domain"];

interface World {
  acl?: boolean; places?: object[]; /** Of the work in OpenAlex. */ type?: string; /** The record stands for the article alone. */ alone?: boolean; /** What Crossref has. */ deposit?: { type: string; abstract: string }; doi?: string; crossrefLicense?: string; contentVersion?: string; abstract?: string;
  arxiv?: { versions: number; license?: string; html?: boolean; withdrawn?: boolean; pdf?: boolean };
  other?: (url: string) => Reply | undefined;
}
const oai = ({ versions, license, withdrawn }: NonNullable<World["arxiv"]>) => `<OAI-PMH><GetRecord><record><metadata><arXivRaw><id>2001.00001</id>${Array.from({ length: versions }, (_, i) => `<version version="v${i + 1}"><date>Mon, 1 Jan 2020 00:00:00 GMT</date><size>${withdrawn && i === versions - 1 ? 0 : 9}kb</size></version>`).join("")}<title>T</title><authors>A. Doe</authors>${license ? `<license>${license}</license>` : ""}</arXivRaw></metadata></record></GetRecord></OAI-PMH>`;
const internet = (world: World) => new FakeWeb((url) => {
  if (url.startsWith("https://aclanthology.org/")) return world.acl ? PDF : { status: 404, type: "text/html", body: "" };
  if (url.startsWith("https://api.openalex.org/works/")) {
    if (!world.places && !world.abstract) return { ...json({ error: "Not Found" }), status: 404 };
    return json({ id: "https://openalex.org/W1", doi: `https://doi.org/${world.doi ?? "10.1000/a"}`, type: world.type ?? "article", ids: world.alone ? {} : { arxiv: "https://arxiv.org/abs/2001.00001" }, locations: world.places ?? [], ...(url.includes("abstract_inverted_index") && world.abstract && { abstract_inverted_index: inverted(world.abstract) }) });
  }
  if (url.includes("api.crossref.org")) return json({ status: "ok", "message-type": "work-list", message: { "total-results": 1, items: [{ DOI: "10.1000/a", ...world.deposit, ...(world.crossrefLicense && { license: [{ URL: world.crossrefLicense, "content-version": world.contentVersion ?? "vor" }] }) }] } });
  if (url.includes("oaipmh.arxiv.org")) return { type: "text/xml", body: world.arxiv ? oai(world.arxiv) : `<OAI-PMH><error code="idDoesNotExist"/></OAI-PMH>` };
  if (url.includes("arxiv.org/html/")) return world.arxiv?.html ? HTML : { status: 404, type: "text/html", body: "none" };
  if (url.includes("arxiv.org/pdf/")) return world.arxiv?.pdf === false ? { status: 503 } : PDF;
  return world.other?.(url);
});
const inverted = (text: string) => { const index: Record<string, number[]> = {}; for (const [i, word] of text.split(" ").entries()) (index[word] ??= []).push(i); return index; };
const place = (version: string, pdf: string | null, more: object = {}) => ({ is_oa: true, version, pdf_url: pdf, landing_page_url: "https://doi.org/10.1000/a", license: null, ...more });

async function read(world: World, ids: SourceId[] = ["doi:10.1000/a", "arxiv:2001.00001"], count = 1, hint?: string): Promise<{ texts: ReadText[]; web: FakeWeb }> {
  const web = internet(world);
  const texts: ReadText[] = [];
  for await (const text of readingChain(new RegistryClient({ net: web.net, now: web.now, sleep: web.sleep }), { id: ids[0]!, ids, redistributable: POLICY, record: { title: "T", authors: ["A. Doe"], venue: "V", year: 2020 }, ...(hint && { openAccessPdf: hint }) })) {
    texts.push(text);
    if (texts.length >= count) break;
  }
  return { texts, web };
}
const brief = ({ facts }: ReadText) => [facts.origin, facts.readAs, facts.readVersion, facts.access];

describe("the open access chain", () => {
  test("prefers the published text of the ACL Anthology, whose license is its policy", async () => {
    const { texts: [text], web } = await read({ acl: true }, ["doi:10.18653/v1/n19-1423", "arxiv:1810.04805"]);
    assert.deepEqual(brief(text!), ["oa:acl", "doi:10.18653/v1/n19-1423", "published", "full_text"]);
    assert.deepEqual([text!.facts.license, text!.facts.redistributable, web.requests.map(({ url }) => url)], [{ spdx: "CC-BY-4.0", url: "https://aclanthology.org/faq/copyright/", via: "acl-anthology" }, true, ["https://aclanthology.org/N19-1423.pdf"]]);
    const { texts: [old] } = await read({ acl: true }, ["doi:10.3115/v1/p14-1146"]);
    assert.deepEqual([old!.facts.license.spdx, old!.facts.redistributable], ["CC-BY-NC-SA-3.0", false]);
    const { texts: [recent] } = await read({ acl: true }, ["doi:10.18653/v1/2020.emnlp-main.550"]);
    assert.equal(recent!.facts.finalUrl, "https://aclanthology.org/2020.emnlp-main.550.pdf");
  });

  test("then the published version, then the accepted one, then arXiv, and says exactly which it was", async () => {
    const places = [place("submittedVersion", "https://repo.example.org/s.pdf"), place("acceptedVersion", "https://repo.example.org/a.pdf"), place("publishedVersion", "https://journal.example.org/p.pdf")];
    const { texts } = await read({ places, arxiv: { versions: 3, html: true }, other: (url) => (url.endsWith(".pdf") ? PDF : undefined) }, undefined, 9);
    assert.deepEqual(texts.map(brief), [
      ["oa:openalex", "doi:10.1000/a", "published", "full_text"], ["oa:openalex", "doi:10.1000/a", "accepted", "full_text"], ["oa:arxiv-html", "arxiv:2001.00001v3", "preprint", "full_text"], ["oa:arxiv-pdf", "arxiv:2001.00001v3", "preprint", "full_text"],
      ["oa:openalex", "doi:10.1000/a", "preprint", "full_text"], ["registry:metadata", "doi:10.1000/a", "unknown", "metadata"],
    ]);
    assert.equal(texts.at(-1)!.degraded, "extraction_failed", "there were texts, and whoever asked could not use them");
  });

  test("a license counts with its version, and only if two parties state it", async () => {
    const world = (license: string | null, crossrefLicense?: string): World => ({ places: [place("publishedVersion", "https://journal.example.org/p.pdf", { license })], ...(crossrefLicense && { crossrefLicense }), other: () => PDF });
    const license = async (one: World) => { const { facts } = (await read(one)).texts[0]!; return [facts.license.spdx, facts.license.via, facts.redistributable]; };
    assert.deepEqual(await license(world("cc-by", "http://creativecommons.org/licenses/by/4.0/")), ["CC-BY-4.0", "crossref", true]);
    assert.deepEqual(await license(world("cc-by")), [null, "openalex:cc-by", false]);
    assert.deepEqual(await license(world("cc-by-nc-nd", "http://creativecommons.org/licenses/by/4.0/")), [null, "openalex:cc-by-nc-nd", false]);
    assert.deepEqual(await license(world(null, "http://creativecommons.org/licenses/by/4.0/")), [null, "openalex", false]);
    assert.deepEqual(await license({ ...world("cc-by", "http://creativecommons.org/licenses/by/4.0/"), contentVersion: "tdm" }), [null, "openalex:cc-by", false], "a license for text mining is not one for readers");
    assert.deepEqual(await license({ ...world("cc-by", "http://creativecommons.org/licenses/by/4.0/"), places: [place("acceptedVersion", "https://repo.example.org/a.pdf", { license: "cc-by" })] }), [null, "openalex:cc-by", false], "the publisher licenses its own version");
    assert.deepEqual(await license(world("cc-by-nc", "https://creativecommons.org/licenses/by-nc/4.0/legalcode")), ["CC-BY-NC-4.0", "crossref", false]);
  });

  test("the license of a preprint is the one arXiv states, and the version is the latest", async () => {
    const { texts: [free] } = await read({ arxiv: { versions: 2, html: false, license: "http://creativecommons.org/licenses/by-sa/4.0/" } });
    assert.deepEqual([...brief(free!).slice(0, 2), free!.facts.license.spdx, free!.facts.redistributable], ["oa:arxiv-pdf", "arxiv:2001.00001v2", "CC-BY-SA-4.0", true]);
    const { texts: [usual] } = await read({ arxiv: { versions: 1, html: true, license: "http://arxiv.org/licenses/nonexclusive-distrib/1.0/" } });
    assert.deepEqual([usual!.facts.license, usual!.facts.redistributable], [{ spdx: null, url: "http://arxiv.org/licenses/nonexclusive-distrib/1.0/", via: "arxiv" }, false]);
  });

  test("of a withdrawn preprint the last version that has a text is read", async () => {
    const { texts: [text] } = await read({ arxiv: { versions: 3, withdrawn: true } });
    assert.equal(text!.facts.readAs, "arxiv:2001.00001v2");
    assert.equal((await read({ arxiv: { versions: 1, withdrawn: true } })).texts[0]!.facts.access, "metadata");
  });

  test("a page that calls itself a PDF is not one", async () => {
    const { texts: [text] } = await read({ places: [place("publishedVersion", "https://journal.example.org/p.pdf")], other: () => ({ type: "application/pdf", body: "<html>please log in</html>" }) }, ["doi:10.1000/a"]);
    assert.equal(text!.facts.access, "metadata");
    assert.equal(text!.attempts.filter(({ fetch }) => fetch.url.includes("journal")).length, 1);
  });

  test("a copy that is not open is not tried", async () => {
    const { texts: [text], web } = await read({ places: [place("publishedVersion", "https://journal.example.org/p.pdf", { is_oa: false })], other: () => PDF }, ["doi:10.1000/a"]);
    assert.equal(text!.facts.access, "metadata");
    assert.ok(!web.requests.some(({ url }) => url.includes("journal")));
  });

  test("copies under other people's DOIs are left alone", async () => {
    const { texts: [text], web } = await read({ places: [place("submittedVersion", "https://clone.example.org/x.pdf", { landing_page_url: "https://doi.org/10.65215/r5bs2d54" })] }, ["doi:10.1000/a"]);
    assert.equal(text!.facts.access, "metadata");
    assert.ok(!web.requests.some(({ url }) => url.includes("clone")));
  });

  test("a record that is not of this work gives neither a copy nor an abstract, whatever made the registry send it", async () => {
    const stray: World = { doi: "10.1000/other", places: [place("publishedVersion", "https://journal.example.org/p.pdf", { landing_page_url: "https://doi.org/10.1000/other" })], abstract: "An abstract of another work", other: () => PDF };
    const { texts, web } = await read(stray, ["doi:10.1000/a"], 9);
    assert.deepEqual([texts.map(brief), web.requests.some(({ url }) => url.includes("journal.example.org"))], [[["registry:metadata", "doi:10.1000/a", "unknown", "metadata"]], false]);
    // A comma separates filters, so OpenAlex cannot be asked for such a DOI in a list, and an empty filter fits every work.
    const awkward = await read({ ...stray, doi: "10.1000/a,b" }, ["doi:10.1000/a,b"], 9);
    assert.ok(!awkward.web.requests.some(({ url }) => /filter=doi%3A(?:&|$)/.test(url)));
  });

  test("the abstract is a text of its own, with the license of the registry that gives it away", async () => {
    const { texts: [text] } = await read({ abstract: "We study things of the world .", alone: true }, ["doi:10.1000/a"]);
    assert.deepEqual([brief(text!), new TextDecoder().decode(text!.bytes), text!.facts.contentType, text!.degraded, text!.facts.redistributable], [["registry:abstract", "doi:10.1000/a", "published", "abstract"], "We study things of the world .", "text/plain", "no_open_access", false]);
    const { texts } = await read({ abstract: "We study .", alone: true, deposit: { type: "journal-article", abstract: "<jats:p>We study.</jats:p>" } }, ["doi:10.1000/a"], 9);
    assert.deepEqual(texts.map(({ facts }) => facts.access), ["abstract", "metadata"], "one abstract is enough");
  });

  test("an abstract is called published only if it can be no other version's", async () => {
    const versionOf = async (world: World, ...ids: SourceId[]) => brief((await read(world, ids)).texts[0]!).slice(1, 3);
    assert.deepEqual(await versionOf({ abstract: "We study .", type: "preprint", doi: "10.1101/2020.01.01.900001" }, "doi:10.1101/2020.01.01.900001"), ["doi:10.1101/2020.01.01.900001", "preprint"], "bioRxiv has DOIs, too");
    assert.deepEqual(await versionOf({ abstract: "We study ." }, "doi:10.1000/a"), ["doi:10.1000/a", "unknown"], "OpenAlex keeps one record for the article and its preprint");
    assert.deepEqual(await versionOf({ deposit: { type: "posted-content", abstract: "<jats:p>We study.</jats:p>" } }, "doi:10.1000/a"), ["doi:10.1000/a", "preprint"]);
    assert.deepEqual(await versionOf({ deposit: { type: "journal-article", abstract: "<jats:p>We study.</jats:p>" } }, "doi:10.1000/a"), ["doi:10.1000/a", "published"]);
  });

  test("of a preprint the abstract of the latest version is read", async () => {
    const atom = (url: string) => ({ type: "application/atom+xml", body: `<feed><entry><id>http://arxiv.org/abs/2001.00001v3</id><title>T</title><summary>${/2001\.00001v[12]/.test(url) ? "An outdated number." : "The right number."}</summary></entry></feed>` });
    const { texts: [text] } = await read({ arxiv: { versions: 3, html: false, pdf: false }, other: (url) => (url.includes("api/query") ? atom(decodeURIComponent(url)) : undefined) }, ["arxiv:2001.00001"]);
    assert.deepEqual([brief(text!), new TextDecoder().decode(text!.bytes)], [["registry:abstract", "arxiv:2001.00001v3", "preprint", "abstract"], "The right number."]);
    assert.match(text!.facts.url!, /^https:\/\/export\.arxiv\.org\/api\/query\?/, "the record names the answer that has the abstract");
  });

  test("when a registry did not answer, nobody says that there is no open copy", async () => {
    const web = new FakeWeb(() => undefined);
    const chain = readingChain(new RegistryClient({ net: web.net, now: web.now, sleep: web.sleep }), { id: "doi:10.1000/a", ids: ["doi:10.1000/a"], redistributable: POLICY, record: { title: "T", authors: [] } });
    const { value } = await chain.next();
    assert.deepEqual([value!.facts.access, value!.degraded], ["metadata", "unreachable"]);
    const { texts: [bare] } = await read({ other: () => undefined, places: [], abstract: "x" }, ["doi:10.1000/a"]);
    assert.equal(bare!.facts.access, "abstract");
    const broken = new FakeWeb((url) => (url.startsWith("https://api.openalex.org/") ? { body: "{" } : undefined));
    const { value: last } = await readingChain(new RegistryClient({ net: broken.net, now: broken.now, sleep: broken.sleep }), { id: "doi:10.1000/a", ids: ["doi:10.1000/a"], redistributable: POLICY, record: { title: "T", authors: [] } }).next();
    assert.equal(last!.facts.access, "metadata", "an answer that nobody can read is none");
  });

  test("the user's own file comes first, and what it is stays open", async () => {
    const web = internet({ acl: true });
    const bytes = new TextEncoder().encode("%PDF-1.7 mine");
    const chain = readingChain(new RegistryClient({ net: web.net, now: web.now, sleep: web.sleep }), { id: "doi:10.18653/v1/n19-1423", ids: ["doi:10.18653/v1/n19-1423"], redistributable: POLICY, record: { title: "T", authors: [] }, own: { bytes, origin: "library:folder" } });
    const { value } = await chain.next();
    assert.deepEqual([value!.facts.origin, value!.facts.readAs, value!.facts.readVersion, value!.facts.license, value!.facts.redistributable, web.requests.length], ["library:folder", `file:${sha256(bytes)}`, "unknown", { spdx: null, via: "user" }, false, 0]);
    const offline = internet({});
    const texts: ReadText[] = [];
    for await (const text of readingChain(new RegistryClient({ net: offline.net, now: offline.now, sleep: offline.sleep }), { id: "doi:10.1000/a", ids: ["doi:10.1000/a"], redistributable: POLICY, record: { title: "T", authors: [] }, own: { bytes, origin: "library:folder" } })) texts.push(text);
    assert.deepEqual(texts.map(({ facts, degraded }) => [facts.access, degraded]), [["full_text", undefined], ["metadata", "extraction_failed"]], "there was a text, and whoever asked could not use it");
    assertValid(EVENTS["snapshot.stored"], { content: { sha256: sha256(bytes), class: "source_text", sources: ["doi:10.18653/v1/n19-1423"] }, source: "doi:10.18653/v1/n19-1423", ...value!.facts, attempts: value!.attempts }, "own file");
  });

  test("a hint of Semantic Scholar comes last, and nobody knows which version it is", async () => {
    const { texts: [text] } = await read({ other: () => PDF }, ["doi:10.1000/a"], 1, "https://somewhere.example.org/x.pdf");
    assert.deepEqual(brief(text!), ["oa:s2", "doi:10.1000/a", "unknown", "full_text"]);
  });

  test("every step is recorded in a form that the ledger takes", async () => {
    const { texts, web } = await read({ places: [place("publishedVersion", "https://journal.example.org/p.pdf")], arxiv: { versions: 2, html: false }, abstract: "An abstract .", other: () => ({ status: 403, type: "text/html", body: "" }) }, undefined, 9);
    assert.deepEqual(texts.map(({ facts }) => facts.origin), ["oa:arxiv-pdf", "registry:abstract", "registry:metadata"]);
    for (const { bytes, facts, attempts, degraded } of texts) {
      const content = web.blobs.put(bytes, { class: "source_text", sources: ["doi:10.1000/a"] });
      assertValid(EVENTS["snapshot.stored"], { content, source: "doi:10.1000/a", ...facts, attempts, ...(degraded && { degraded }) }, facts.origin);
    }
    assert.deepEqual(texts[0]!.attempts.map(({ origin, fetch }) => [origin, fetch.outcome]), [["oa:openalex", "ok"], ["oa:openalex", "undetermined"], ["oa:arxiv-html", "ok"], ["oa:arxiv-html", "not_found"], ["oa:arxiv-pdf", "ok"]]);
  });
});

test("license URLs become SPDX identifiers only when the version is in them", () => {
  for (const [url, spdx] of [["https://creativecommons.org/licenses/by/4.0/", "CC-BY-4.0"], ["http://creativecommons.org/licenses/by-nc-nd/3.0/legalcode", "CC-BY-NC-ND-3.0"], ["https://creativecommons.org/publicdomain/zero/1.0/", "CC0-1.0"], ["https://creativecommons.org/publicdomain/mark/1.0/", "public-domain"], ["https://creativecommons.org/licenses/by/3.0/us/", undefined], ["https://creativecommons.org/licenses/nc/1.0/", undefined], ["https://www.elsevier.com/tdm/userlicense/1.0/", undefined], ["https://creativecommons.org/licenses/", undefined], ["https://evil.example.org/creativecommons.org/licenses/by/4.0/", undefined]] as const) assert.equal(spdxOf(url), spdx, url);
});
