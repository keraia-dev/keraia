// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { Answers, deriveEntry, entryChecks, readAnswer } from "@keraia/kernel/registry";
import { CheckRecord, assertValid } from "@keraia/schema";
import { type BibliographyReport, RegistryClient, checkBibliography, readBibliography } from "../src/index.ts";
import { readCases } from "./support/corpus.ts";
import { FakeWeb } from "./support/net.ts";
import { readRecorded, replay } from "./support/replay.ts";

const DIR = join(import.meta.dirname, "corpus");
const CASES = new Map(readCases(join(DIR, "cases.jsonl")).map((one) => [one.id, one.bib]));
const RECORDED = readRecorded(join(DIR, "responses.jsonl"));
const bib = (...ids: string[]) => ids.map((id) => CASES.get(id) ?? assert.fail(id)).join("\n");

async function check(content: string, path = "refs.bib"): Promise<BibliographyReport & { web: FakeWeb }> {
  const web = new FakeWeb(replay(RECORDED));
  return { ...(await checkBibliography(readBibliography({ path, content }), new RegistryClient({ net: web.net, now: web.now, sleep: web.sleep }))), web };
}
const entry = async (id: string) => (await check(bib(id))).entries[0]!;

describe("a checked bibliography", () => {
  test("a wrong DOI: whose it is, and the right one", async () => {
    const { reasons, differences, corrections, found } = await entry("wrong-doi/devlin-etal-2019-bert");
    assert.deepEqual(reasons, ["identifier_conflict"]);
    assert.deepEqual([found[0]!.registry, found[0]!.year, found[0]!.venue], ["dblp", 2019, "NAACL-HLT"]);
    assert.deepEqual(differences.map(({ field, severity, claimed, registered }) => [field, severity, claimed, registered]), [["identifier", "error", "10.18653/v1/2020.emnlp-main.550", "Dense Passage Retrieval for Open-Domain Question Answering"]]);
    assert.deepEqual(corrections.map(({ field, value, why }) => [field, value, why]), [["doi", "10.18653/v1/n19-1423", "wrong"]]);
  });

  test("a chimera: which work it resembles, and who wrote that", async () => {
    const { reasons, differences, corrections } = await entry("replaced-author/karpukhin-etal-2020-dense");
    assert.deepEqual(reasons, ["author_mismatch"]);
    assert.match(differences.find(({ field }) => field === "authors")!.detail!, /not registered: Luke Zettlemoyer; left out: Danqi Chen/);
    assert.match(corrections.find(({ field }) => field === "author")!.value, /^Karpukhin, Vladimir and .*Chen, Danqi/);
  });

  test("a wrong year and a changed title are named with the registered values", async () => {
    const year = await entry("wrong-year/devlin-etal-2019-bert");
    assert.deepEqual([year.reasons, year.corrections.find(({ field }) => field === "year")?.value], [["year_mismatch"], "2019"]);
    const title = await entry("changed-title/lecun1998gradient");
    assert.deepEqual([title.reasons, title.differences.find(({ field }) => field === "title")?.detail], [["title_mismatch"], '"speech" → "document"']);
  });

  test("a correct entry gets advice: the missing DOI, the published version", async () => {
    const plain = await entry("chen2016xgboost");
    assert.deepEqual([plain.verdict, plain.corrections, plain.differences.filter(({ severity }) => severity === "error")], ["pass", [], []]);
    assert.deepEqual((await entry("he2016deep")).corrections.map(({ field, value, why }) => [field, value, why]), [["doi", "10.1109/cvpr.2016.90", "missing"]]);
    const preprint = await entry("devlin2018bert");
    assert.deepEqual([preprint.verdict, preprint.corrections.at(-1)!.field, preprint.corrections.at(-1)!.value, preprint.corrections.at(-1)!.why], ["pass", "entry", "doi:10.18653/v1/n19-1423", "published_version"]);
    assert.equal(preprint.corrections.at(-1)!.registry, "dblp", "the registry whose record it is, not whichever answered first");
  });

  test("what differs a little in a genuine entry is a note, next to the registered value", async () => {
    const bert = CASES.get("devlin-etal-2019-bert")!;
    const shown = ({ verdict, differences, corrections }: BibliographyReport["entries"][number]) => [verdict, differences.map(({ field, severity, detail }) => [field, severity, detail]), corrections.map(({ field, why }) => [field, why])];
    const changed = async (from: string, to: string) => { assert.ok(bert.includes(from), from); return shown((await check(bert.replace(from, to))).entries[0]!); };
    assert.deepEqual(await changed("year = {2019}", "year = {2020}"), ["pass", [["year", "note", undefined]], []]);
    assert.deepEqual(await changed("Understanding}", "Understandign}"), ["pass", [["title", "note", '"understandign" → "understanding"']], [["title", "wrong"]]]);
    assert.deepEqual(await changed("  title = ", "  annote = "), ["pass", [], [["title", "missing"]]]);
    assert.deepEqual(await changed("Pre-training", "Pre-Training"), ["pass", [], []], "capitals are a matter of style");
    assert.deepEqual(await changed("the 2019 Conference of the North {A}merican Chapter", "the 57th Annual Meeting"), ["pass", [["venue", "note", undefined]], []]);
    assert.deepEqual(await changed(" and Lee, Kenton and Toutanova, Kristina", ""), ["pass", [["authors", "note", "left out: Kenton Lee, Kristina Toutanova"]], []]);
    // DBLP has another edition as well, and lists it first.
    assert.deepEqual(shown(await entry("bishop2006pattern")), ["pass", [], [["doi", "missing"]]]);
    assert.deepEqual(shown((await check(CASES.get("devlin2018bert")!.replace("arXiv preprint arXiv:1810.04805", "arXiv"))).entries[0]!)[2], [["eprint", "missing"], ["entry", "published_version"]]);
  });

  test("whatever is wrong with an entry is a reason, also that a chimera names a retracted article", async () => {
    const all = replay(RECORDED);
    const nothing = (url: string) => ({ body: JSON.stringify(url.includes("dblp") ? { result: { hits: { "@total": "0" } } } : url.includes("crossref") ? { status: "ok", "message-type": "work-list", message: { "total-results": 0, items: [] } } : { meta: { count: 0 }, results: [] }) });
    const web = new FakeWeb((url) => (/query\.title|autocomplete|search\/publ/.test(url) ? nothing(url) : all(url)));
    const { entries: [one] } = await checkBibliography(readBibliography({ path: "a.bib", content: CASES.get("retracted/lacour2014contact")!.replace("Green, Donald P", "Smithson, Ann") }), new RegistryClient({ net: web.net, now: web.now, sleep: web.sleep }));
    assert.deepEqual([one!.verdict, one!.reasons], ["fail", ["author_mismatch", "retracted"]]);
  });

  test("a work nobody knows gets one reason, and a namesake corrects nothing", async () => {
    assert.deepEqual((await entry("hochreiter1991untersuchungen")).reasons, ["no_independent_record"]);
    const book = await entry("added-author/bishop2006pattern");
    assert.deepEqual([book.verdict, book.reasons, book.corrections], ["inconclusive", ["ambiguous_match"], []]);
    assert.deepEqual((await entry("invented/video")).corrections, []);
    const chimera = await entry("chimera/srivastava2014dropout");
    assert.deepEqual([chimera.reasons, chimera.corrections, chimera.differences.map(({ field }) => field)], [["author_mismatch"], [], ["authors", "year"]], "nobody can say which of the two works was meant");
  });

  test("a preprint and its publication are one work, also if every entry names another form", async () => {
    const { duplicates, entries } = await check(bib("devlin2018bert", "devlin-etal-2019-bert"));
    assert.deepEqual([duplicates, entries.map(({ resolved }) => resolved)], [[{ by: "work", entries: [0, 1] }], ["arxiv:1810.04805", "doi:10.18653/v1/n19-1423"]]);
  });

  test("a retraction is shown with its notice and its number in Retraction Watch", async () => {
    const { notices } = await entry("retracted/wakefield1998ileal");
    assert.deepEqual(notices.find(({ record }) => record !== undefined && record === "4036"), { effect: "retracted", type: "retraction", date: "2010-02-06", doi: "10.1016/s0140-6736(10)60175-4", record: "4036" });
  });

  test("the address of another work is shown like a wrong DOI", async () => {
    const wrong = CASES.get("chen2016xgboost")!.replace(/\}\s*$/, ",\n  url = {https://aclanthology.org/doi/10.18653/v1/N19-1423/full}\n}");
    const { entries: [one] } = await check(wrong);
    assert.deepEqual([one!.reasons, one!.differences.map(({ field, severity, claimed }) => [field, severity, claimed])], [["identifier_conflict"], [["identifier", "error", "10.18653/v1/n19-1423"]]]);
    // An invented work with the DOI of a real one: comparing their titles and authors would tell nobody anything.
    const { entries: [invented] } = await check(CASES.get("invented/video")!.replace(/\n/, "\n  doi = {10.18653/v1/N19-1423},\n"));
    assert.deepEqual([invented!.reasons, invented!.differences.map(({ field }) => field), invented!.corrections], [["identifier_conflict"], ["identifier"], []]);
  });

  test("a retracted work fails although every field is right", async () => {
    const { reasons, checks } = await entry("retracted/lacour2014contact");
    assert.deepEqual([reasons, checks.map(({ code, verdict }) => [code, verdict])], [["retracted"], [["D-ID", "pass"], ["D-RETRACT", "fail"], ["D-VERSION", "pass"]]]);
  });

  test("the document: keys that lead nowhere, entries nobody cites, one work under two keys", async () => {
    const twice = CASES.get("he2016deep")!.replace("{he2016deep,", "{resnet,");
    const report = await check(`\\cite{he2016deep,typo}\n\\cite{resnet}\n\\begin{thebibliography}{9}\\end{thebibliography}`, "a.tex");
    assert.deepEqual(report.undefinedKeys.map(({ key, line }) => [key, line]), [["he2016deep", 1], ["typo", 1], ["resnet", 2]]);
    const web = new FakeWeb(replay(RECORDED));
    const source = readBibliography({ path: "a.tex", content: "\\cite{he2016deep}\\bibliography{refs}" }, () => `${bib("he2016deep", "lecun2015deep")}\n${twice}`);
    const { duplicates, uncitedKeys, undefinedKeys } = await checkBibliography(source, new RegistryClient({ net: web.net, now: web.now, sleep: web.sleep }));
    assert.deepEqual([duplicates, uncitedKeys, undefinedKeys], [[{ by: "work", entries: [0, 2] }], ["lecun2015deep", "resnet"], []]);
  });

  test("with every registry down nothing is concluded, and the report says who was silent", async () => {
    const web = new FakeWeb(() => undefined);
    const { entries, summary } = await checkBibliography(readBibliography({ path: "a.bib", content: bib("he2016deep", "invented/video", "wrong-doi/breiman2001random") }), new RegistryClient({ net: web.net, now: web.now, sleep: web.sleep }));
    assert.deepEqual(summary, { total: 3, pass: 0, fail: 0, inconclusive: 3 });
    assert.ok(entries.every(({ silent, reasons }) => silent.length > 0 && reasons.includes("registry_unavailable")));
  });

  test("who was silent is named only where the result depends on it", async () => {
    const all = replay(RECORDED);
    const web = new FakeWeb((url) => (url.includes("openalex") ? undefined : all(url)));
    const { entries } = await checkBibliography(readBibliography({ path: "a.bib", content: bib("invented/routing", "invented/neuroimage") }), new RegistryClient({ net: web.net, now: web.now, sleep: web.sleep }));
    // DBLP has the conference in full, so its "no" is enough. It does not have the journal.
    assert.deepEqual(entries.map(({ verdict, reasons, silent }) => [verdict, reasons, silent]), [["fail", ["not_found"], []], ["inconclusive", ["registry_unavailable"], ["openalex"]]]);
  });

  test("only identifiers, titles, surnames and names of journals leave the machine", async () => {
    const secret = CASES.get("he2016deep")!.replace(/\}$/, "  note = {SECRET reviewer comment},\n  file = {/home/SECRET/x.pdf},\n  abstract = {SECRET},\n  keywords = {SECRET}\n}");
    const { web } = await check(secret);
    assert.ok(web.requests.length > 0 && web.requests.every(({ url }) => !url.includes("SECRET")));
  });

  test("its checks are valid records, and the stored responses alone repeat them", async () => {
    const ids = ["he2016deep", "devlin2018bert", "wrong-doi/chen2016xgboost", "replaced-author/he2016deep", "retracted/wakefield1998ileal", "invented/video", "loshchilov2017fixing", "hochreiter1991untersuchungen"];
    const { entries, web } = await check(bib(...ids));
    for (const { checks, entry: { csl, key }, index } of entries) {
      for (const one of checks) assertValid(CheckRecord, { check: "01JE0000000000000000000001", target: { bibliography: "01JE0000000000000000000002", entry: index }, ...one }, key);
      const answers = checks.flatMap(({ responses }) => responses ?? []).map((response) => readAnswer(response, response.fetch.outcome !== "undetermined" && response.fetch.body ? web.blobs.get(response.fetch.body) : undefined) ?? assert.fail(response.fetch.url));
      assert.deepEqual(entryChecks(deriveEntry(csl, new Answers(answers))), checks, key);
    }
  });
});
