// SPDX-License-Identifier: AGPL-3.0-only

// Vectors for docs/bundle-format/registries.md: recorded answers of registries, and what follows from them.

import type { RegistryResponse } from "@keraia/schema";
import { type Answers, type CslItem, type Derivation, type Person, type Question, compareAuthors, compareTitles, claimedWork, deriveEntry, deriveSnapshotIdentity, deriveSourceChecks, findArxivId, findDoi, isEnglish, personFromName, plainText, readAnswer, requestFor, sameVenue, samePerson, venueSeries, wordsOf } from "../../../kernel/src/registry/index.ts";
import { FakeRegistries, type FakeWork, bodies, sample, settle, told } from "../../../kernel/test/support/registry.ts";
import { type Files, pretty } from "./files.ts";

const ARTICLE: FakeWork = { title: "Deep Residual Learning for Image Recognition", authors: ["Kaiming He", "Xiangyu Zhang", "Shaoqing Ren", "Jian Sun"], year: 2016, venue: "CVPR", doi: "10.1109/cvpr.2016.90", dblp: "conf/cvpr/HeZRS16", type: "proceedings-article" };
const PREPRINT: FakeWork = { title: ARTICLE.title, authors: ARTICLE.authors, year: 2015, venue: "CoRR", arxiv: "1512.03385", dblp: "journals/corr/HeZRS15", latest: 2 };
const NETS: FakeWork = { title: "Generative Adversarial Nets", authors: ["Ian Goodfellow", "Jean Pouget-Abadie", "Mehdi Mirza"], year: 2014, venue: "NIPS", dblp: "conf/nips/GoodfellowPM14" };
const MASK: FakeWork = { title: "Mask R-CNN for Instance Segmentation of Objects", authors: ["Kaiming He", "Georgia Gkioxari"], year: 2017, venue: "ICCV", doi: "10.1109/iccv.2017.322", dblp: "conf/iccv/HeG17", type: "proceedings-article" };
const RENAMED: FakeWork = { title: "Decoupled Weight Decay Regularization", earlier: ["Fixing Weight Decay Regularization in Adam"], authors: ["Ilya Loshchilov", "Frank Hutter"], year: 2017, arxiv: "1711.05101", latest: 3 };
const STUDY: FakeWork = { title: "Early Treatment of Acute Stroke in Older Adults", authors: ["Ann Lee", "Bo Chen", "Carla Diaz"], year: 2019, venue: "Journal of Stroke Care", doi: "10.1000/stroke.1" };
const WORKS = [ARTICLE, PREPRINT, NETS, MASK, RENAMED, STUDY];

const nameOf = (name: string) => ({ given: name.slice(0, name.lastIndexOf(" ")), family: name.slice(name.lastIndexOf(" ") + 1) });
const entry = (work: FakeWork, changes: Partial<CslItem> = {}): CslItem => ({
  type: "paper-conference", title: work.title, author: work.authors.map(nameOf), issued: { "date-parts": [[work.year]] }, ...(work.venue && { "container-title": work.venue }), ...(work.doi && { DOI: work.doi }), ...changes,
});
const without = (item: CslItem, ...keys: (keyof CslItem)[]) => Object.fromEntries(Object.entries(item).filter(([key]) => !keys.includes(key as keyof CslItem))) as unknown as CslItem;
const year = (value: number) => ({ issued: { "date-parts": [[value]] } });

const INVENTED = "Contrastive Learning of Sparse Attention for the Prediction of Bridges";
const noticed = (...notices: string[]) => [{ ...STUDY, notices }];
const ENTRIES: [name: string, csl: CslItem, works?: FakeWork[], down?: string[]][] = [
  ["everything agrees", entry(ARTICLE)],
  ["a preprint that has been published", entry(PREPRINT, { type: "article", archive: "arXiv", archive_location: "1512.03385v1" })],
  ["a preprint with a newer version", entry(RENAMED, { type: "article", URL: "https://arxiv.org/abs/1711.05101v1" })],
  ["the title of an earlier version", entry(RENAMED, { title: RENAMED.earlier![0]!, note: "arXiv:1711.05101" })],
  ["the DOI of another work", entry(NETS, { DOI: MASK.doi! })],
  ["a DOI that does not exist", entry(ARTICLE, { DOI: "10.1109/cvpr.2016.99999" })],
  ["another author", entry(ARTICLE, { author: [...ARTICLE.authors.slice(0, 3), "Ann Other"].map(nameOf) })],
  ["authors in another order, which only one registry knows", entry(STUDY, { author: STUDY.authors.toReversed().map(nameOf) })],
  ["authors in another order, which two registries know", entry(ARTICLE, { author: ARTICLE.authors.toReversed().map(nameOf) })],
  ["another year", entry(ARTICLE, year(2011))],
  ["the year before", entry(ARTICLE, year(2017))],
  ["and others", entry(ARTICLE, { author: [nameOf("Kaiming He"), { literal: "others" }] })],
  ["one author left out", entry(ARTICLE, { author: ARTICLE.authors.slice(0, 3).map(nameOf) })],
  ["a slip in the title", entry(ARTICLE, { title: "Deep Residual Lerning for Image Recognition" })],
  ["another word in the title", entry(ARTICLE, { title: "Deep Recurrent Learning for Image Recognition" })],
  ["no identifier", entry(NETS)],
  ["no identifier, and no such work", { ...entry(NETS), title: INVENTED, "container-title": "Advances in Neural Information Processing Systems" }],
  ["no such work, in a place that registries often miss", { ...entry(NETS), title: INVENTED, "container-title": "Workshop on Bridges" }],
  ["no such work, and a registry is silent", { ...entry(NETS), title: INVENTED, "container-title": "Advances in Neural Information Processing Systems" }, WORKS, ["crossref"]],
  ["doi.org is silent", entry(ARTICLE), WORKS, ["doi.org"]],
  ["the registry of the DOI is silent", entry(ARTICLE), WORKS, ["crossref"]],
  ["only OpenAlex is silent", entry(ARTICLE), WORKS, ["openalex"]],
  ["neither title nor identifier", { type: "book", author: [nameOf("Ann Lee")] }],
  ["a text that nobody took apart", { type: "document", note: `Lee, A. et al. ${STUDY.title}. doi:10.1000/stroke.1` }],
  ["retracted", entry(STUDY), noticed("retraction")],
  ["retracted and reinstated", entry(STUDY), noticed("retraction", "reinstatement")],
  ["corrected, with a concern", entry(STUDY), noticed("erratum", "expression_of_concern")],
  ["a notice of unknown type", entry(STUDY), noticed("removal_of_figure")],
  ["retracted in OpenAlex alone", entry(STUDY), [{ ...STUDY, openalex: { retracted: true } }]],
  ["a withdrawn preprint", entry(RENAMED, { type: "article", note: "arXiv:1711.05101" }), [{ ...RENAMED, withdrawn: true }], ["datacite"]],
];

const conclusion = ({ verdict, reason, flags, resolved, reinstated }: Derivation & { resolved?: string; reinstated?: true }) => ({ verdict, ...(reason !== undefined && { reason }), flags, ...(resolved !== undefined && { resolved }), ...(reinstated && { reinstated }) });
const recorded = (...checks: Derivation[]): RegistryResponse[] => [...new Set(checks.flatMap(({ evidence }) => evidence))];

/** `checks` hold what `check.recorded` would; `responses` stand for the answers of all three. */
function conclude(name: string, facts: object, derive: (known: Answers) => { identity: Derivation; retraction: Derivation; version: Derivation; open: Question[] }, works = WORKS, down: string[] = []) {
  const registries = new FakeRegistries(...works);
  for (const registry of down) registries.down.add(registry);
  const { identity, retraction, version } = settle(derive, registries);
  return { name, ...facts, checks: { "D-ID": conclusion(identity), "D-RETRACT": conclusion(retraction), "D-VERSION": conclusion(version) }, responses: recorded(identity, retraction, version) };
}

const SOURCES: [name: string, work: FakeWork, id: `doi:${string}` | `arxiv:${string}`, aliases: `arxiv:${string}`[], works?: FakeWork[]][] = [
  ["two witnesses", ARTICLE, "doi:10.1109/cvpr.2016.90", ["arxiv:1512.03385"]],
  ["one witness", STUDY, "doi:10.1000/stroke.1", [], [{ ...STUDY, openalex: { unknown: true } }]],
  ["the preprint of a retracted article", PREPRINT, "arxiv:1512.03385", [], [{ ...ARTICLE, notices: ["retraction"] }, PREPRINT]],
];

const QUESTIONS: Question[] = [
  { ask: "agency", dois: ["10.1000/a(b)c", "10.48550/arxiv.1512.03385"] }, { ask: "csl", doi: "10.1000/ä'b" }, { ask: "dois", registry: "crossref", dois: ["10.1000/a", "10.1000/b;c"] }, { ask: "dois", registry: "crossref", dois: ["10.1000/a,b"] },
  { ask: "dois", registry: "datacite", dois: ["10.5281/zenodo.1"] }, { ask: "dois", registry: "datacite", dois: ["10.1000/a,b"] }, { ask: "dois", registry: "openalex", dois: ["10.1000/a"] }, { ask: "openalex", id: "W1" },
  { ask: "title", registry: "crossref", words: "deep learning" }, { ask: "title", registry: "crossref", words: "deep learning", author: "lecun" }, { ask: "title", registry: "arxiv", words: "Mercury's 0.3" },
  { ask: "title", registry: "openalex", words: "What's in a name?" }, { ask: "title", registry: "dblp", words: "deep learning" }, { ask: "title", registry: "dblp", words: "deep learning", author: "lecun" },
  { ask: "arxiv", id: "1706.03762", version: 1 }, { ask: "arxiv-history", id: "hep-th/9901001" },
];

/** What the registries really sent. `works` are the records as B.8 reduces them. */
const REAL: [question: Question, file: string, options?: Parameters<typeof told>[2]][] = [
  [{ ask: "agency", dois: ["10.48550/arxiv.1706.03762", "10.1038/s41586-021-03819-2", "10.9999/nope"] }, "doi-ra-batch.json"],
  [{ ask: "dois", registry: "crossref", dois: ["10.1000/a,b"] }, "crossref-work-404.txt", { status: 404, type: "text/plain" }],
  [{ ask: "dois", registry: "crossref", dois: ["10.9999/nope"] }, "crossref-list-empty.json"],
  [{ ask: "dois", registry: "datacite", dois: ["10.1000/a,b"] }, "datacite-doi-404.json", { status: 404 }],
  [{ ask: "dois", registry: "openalex", dois: ["10.1000/a,b"] }, "openalex-work-404.json", { status: 404 }],
  [{ ask: "title", registry: "dblp", words: "zzqxjv" }, "dblp-search-empty.json"],
  [{ ask: "title", registry: "dblp", words: "bert" }, "dblp-old-host-bot-wall.html", { status: 202, type: "text/html" }],
  [{ ask: "arxiv", id: "2399.99999", version: 1 }, "arxiv-query-missing.xml", { type: "application/atom+xml" }],
  [{ ask: "arxiv", id: "1706.03762", version: 7 }, "arxiv-query-ok.xml", { type: "application/atom+xml" }],
  [{ ask: "arxiv-history", id: "2306.99999" }, "arxiv-oai-missing.xml", { type: "text/xml" }],
  [{ ask: "arxiv-history", id: "2612.25107" }, "arxiv-oai-raw-withdrawn.xml", { type: "text/xml" }],
  [{ ask: "dois", registry: "crossref", dois: ["10.1000/x"] }, "crossref-list-empty.json", { redirects: [{ status: 302, url: "https://login.example.org/works" }] }],
];

const TITLES: [claimed: string, registered: string][] = [
  ["Attention is all you need", "Attention Is All You Need."], ["Attention", "Attention"], ["", "Attention"], ["BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding", "BERT"], ["Pre-training of Deep Bidirectional Transformers", "Pretraining of deep bidirectional transformers: a study"],
  ["Untersuchungen über das logische Schließen", "Untersuchungen \ufffdber das logische Schlie\ufffden"], ["RETRACTED: A study of things in the world", "A study of things in the world"], ["Deep Lerning for Image Recognition", "Deep Learning for Image Recognition"], ["Increase of the pressure in the lung", "Decrease of the pressure in the lung"],
  ["A Theory of Everything, Part I", "A Theory of Everything, Part II"], ["Modelling the colour of tumours", "Modeling the color of tumors"], ["Learning <i>K</i>-means in $\\ell_1$", "Learning K-means in l1"], ["Networks in Graphs", "Graphs in Networks"], ["Pattern Recognition (2nd ed.)", "Pattern Recognition"], ["GPT-3 does arithmetic in the head", "GPT-4 does arithmetic in the head"],
  ...["Transformers: Attention is all you need", "Data from: Attention is all you need", "Part II: Attention is all you need", "Attention is all you need: Reply", "Attention is all you need: a survey"].flatMap((title): [string, string][] => [["Attention is all you need", title], [title, "Attention is all you need"]]),
];
const PEOPLE: [Person, Person][] = ([
  ["Jürgen Müller", "Juergen Mueller"], ["J. Müller", "Jürgen Müller"], ["Yu. Manin", "Yuri Manin"], ["Wei Li", "Wen Li"], ["Wei Li", "Li Wei"], ["Bill Gates", "William Gates"], ["Pafnuty Tschebyscheff", "Pafnuty Chebyshev"], ["Ann Lee", "Bo Lee"], ["Ann Lee", "Ann Le"], ["Vincent van Gogh", "Vincent Gogh"], ["Ana Gil Rueda", "Ana Gil"], ["Иван Петров", "Ivan Petrov"], ["Karl Goldberg", "Karl Goldbreg"],
] as const).map(([a, b]) => [nameOf(a), nameOf(b)]);
const LISTS: [claimed: string[], truncated: boolean, registered: string[], complete: boolean | null][] = [
  [["Ann Lee", "Bo Chen"], false, ["Ann Lee", "Bo Chen"], true], [["Ann Lee"], false, ["Ann Lee", "Bo Chen"], true], [["Ann Lee"], true, ["Ann Lee", "Bo Chen"], true], [["Ann Lee", "Carla Diaz"], true, ["Ann Lee", "Bo Chen", "Carla Diaz"], true], [["Bo Chen", "Ann Lee"], false, ["Ann Lee", "Bo Chen"], true], [["Bo Chen"], true, ["Ann Lee", "Bo Chen"], true],
  [["Ann Lee", "Eve Novak"], false, ["Ann Lee", "Bo Chen"], true], [["Ann Lee", "Bo Chen"], false, ["Ann Lee"], null], [["Ann Lee", "Bo Chen", "Eve Novak"], false, ["Ann Lee", "Bo Chen"], false], [["Eve Novak"], false, ["Ann Lee"], null], [["Tom Lee", "Bo Chen"], false, ["Ann Lee", "Bo Chen"], true], [["Tom Lee"], false, ["Ann Lee"], true], [[], false, ["Ann Lee"], null],
];
const VENUES: [string, string][] = [
  ["NeurIPS", "Advances in Neural Information Processing Systems 30"], ["ICML", "ICLR"], ["J. Mach. Learn. Res.", "Journal of Machine Learning Research"], ["Phys. Rev. Lett.", "Physical Review Letters"], ["Image Processing", "Signal Processing"], ["PNAS", "Proceedings of the National Academy of Sciences"], ["Nature", "Nature Medicine"], ["Journal of Stroke", "Journal of Stroke Care"], ["Proceedings of the IEEE", "Annual"],
];
const DOIS = [
  "10.1000/ABC", "https://doi.org/10.1000/abc.", "doi:10.1000/abc)", "(10.1000/a(b)c)", "10.1000/a&amp;b", "https://example.org/10.1000/abc/full?x=1", "10.1000%2Fabc", "https://doi.org/10.48550/arXiv.1706.03762v5", "10.5555/12345", "10.1000/", "10.1000/a\\_b", "10.123/x", "10.1000/İ", "see 10.1000/a, and 10.1000/b",
];
const ARXIV = ["arXiv:1706.03762v5 [cs.CL]", "https://arxiv.org/pdf/1706.03762", "1706.03762", "arXiv preprint 1706.03762", "arxiv.org/abs/math.GT/0309136", "arXiv:hep-th/9901001v2", "abs/1706.037621"];
const CLAIMS: CslItem[] = [
  { type: "article-journal", title: "A <b>Title</b>", URL: "https://www.example.org/doi/10.1000/abc.12v1.full.pdf", note: "arXiv:1706.03762 [cs]\nsee also 10.1000/other for details; PMID 1", author: [{ family: "Lee", given: "Ann" }, { family: "others" }], issued: { "date-parts": [[2020, 1]] } },
  { type: "article", title: "T", number: "arXiv:1706.03762v2" }, { type: "article-journal", title: "T", "container-title": "bioRxiv" }, { type: "webpage", note: "Everything in one text, 10.1000/x" }, { type: "book", title: "T", editor: [{ family: "Lee" }], publisher: "10.1000/x" },
];

const FILLED = "Many words about other matters stand here and fill the page. ".repeat(12);
const SNAPSHOTS: [name: string, ids: string[], titles: string[], authors: Person[], text: string, pages?: [number, number][]][] = [
  ["the title, divided at the end of a line", ["doi:10.1000/a"], [ARTICLE.title], [], `Deep Residual Learn-\ning for Image Recognition\nKaiming He\n${FILLED}`],
  ["the stamp of this preprint", ["arxiv:1512.03385"], ["Another title altogether, it seems"], [], `arXiv:1512.03385v1  [cs.CV] 10 Dec 2015\n${FILLED}`],
  ["the stamp of another preprint", ["arxiv:1512.03385"], [ARTICLE.title], [], `arXiv:1706.03762v5 [cs.CL] ${ARTICLE.title}`],
  ["a comment on the work", ["doi:10.1000/a"], [ARTICLE.title], [], `Comment on: ${ARTICLE.title}\n${FILLED}`],
  ["the title only on the third page", ["doi:10.1000/a"], [ARTICLE.title], [], `${FILLED}\n${ARTICLE.title}`, [[0, 10], [10, 600], [600, FILLED.length + 45]]],
  ["another work", ["doi:10.1000/a"], [ARTICLE.title], [], FILLED],
  ["a scan", ["doi:10.1000/a"], [ARTICLE.title], [], "Page 1"],
  ["a short title next to the author", ["doi:10.1000/a"], ["Deep learning"], [nameOf("Yann LeCun")], `Deep learning\nYann LeCun\n${FILLED}`],
  ["a short title in a sentence", ["doi:10.1000/a"], ["Deep learning"], [nameOf("Yann LeCun")], `We use deep learning as LeCun does.\n${FILLED}`],
];

export function registryVectors(): Files {
  const entries = ENTRIES.map(([name, csl, works, down]) => conclude(name, { csl }, (known) => deriveEntry(csl, known), works, down));
  const sources = SOURCES.map(([name, work, id, aliases, works]) => { const csl = work.doi ? entry(work) : without(entry(work, { type: "article", note: `arXiv:${work.arxiv}` }), "container-title"); return conclude(name, { source: id, aliases, csl }, (known) => deriveSourceChecks({ id, aliases, csl }, known), works); });
  const real = REAL.map(([question, file, options]) => {
    const { response, body } = told(question, sample(file), options);
    const { silence, total, complete, works, agencies } = readAnswer(response, body)!;
    return { response, says: silence !== undefined ? { silence } : { total, complete, ...(agencies.size > 0 && { agencies: Object.fromEntries(agencies) }), works } };
  });
  const isUsed = new Set<string>([...entries, ...sources].flatMap(({ responses }) => responses).concat(real.map(({ response }) => response)).flatMap(({ fetch }) => (fetch.outcome === "undetermined" ? [] : [fetch.sha256])));
  return new Map([["vectors/registries.json", pretty({
    about: "Vectors for docs/bundle-format/registries.md. `bodies` holds the body of every answer by its SHA-256, as text in UTF-8. The registries behind `entries` and `sources` are made up, the works too in part; `answers` are real ones.",
    words: [...TITLES.flat(), "Naïve Bayes &amp;amp; $\\beta$-VAE", "L’Hôpital’s rule", "x&#0;&#x41;&unknown;", "ﬁne Ⅳ ½", "H<sub>2</sub>O"].map((input) => ({ input, plain: plainText(input), words: wordsOf(input), english: isEnglish(input) })),
    dois: DOIS.map((input) => ({ input, doi: findDoi(input) ?? null })), arxiv: ARXIV.map((input) => ({ input, found: findArxivId(input) ?? null })),
    claims: CLAIMS.map((csl) => ({ csl, claim: claimedWork(csl) })),
    titles: TITLES.map(([claimed, registered]) => ({ claimed, registered, ...compareTitles(claimed, [registered]) })),
    names: ["Lee, Ann", "Ann Lee", "van Dijk AB", "Ludwig van Beethoven", "King, Jr., Martin Luther", "Wei Li 0009", "OpenAI"].map((input) => ({ input, person: personFromName(input) })),
    persons: PEOPLE.map(([a, b]) => ({ a, b, relation: samePerson(a, b) })),
    authors: LISTS.map(([claimed, truncated, registered, complete]) => ({ claimed, truncated, registered, complete, ...compareAuthors(claimed.map(nameOf), truncated, registered.map(nameOf), complete ?? undefined) })),
    venues: VENUES.map(([a, b]) => ({ a, b, series: [venueSeries(a) ?? null, venueSeries(b) ?? null], same: sameVenue(a, b) })),
    requests: QUESTIONS.map((question) => { const { registry, url, accept } = requestFor(question); return { question, registry, url: new URL(url).href, accept }; }),
    answers: real, entries, sources,
    snapshots: SNAPSHOTS.map(([name, ids, titles, authors, content, pages]) => ({ name, ids, titles, authors, text: content, pages: pages ?? [], ...deriveSnapshotIdentity({ ids: ids as `doi:${string}`[], titles, authors }, { text: content, pages: pages ?? [] }) })),
    bodies: Object.fromEntries([...bodies].filter(([hash]) => isUsed.has(hash)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([hash, body]) => [hash, new TextDecoder("utf-8", { fatal: true }).decode(body)])),
  })]]);
}
