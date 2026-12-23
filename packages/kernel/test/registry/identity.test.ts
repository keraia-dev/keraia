// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Answers, type CslItem, type Question, claimedWork, deriveIdentity, requestFor } from "../../src/registry/index.ts";
import { forAll } from "../support/random.ts";
import { FakeRegistries, type FakeWork, answer, reread, settle, silent } from "../support/registry.ts";

const RESNET: FakeWork = { title: "Deep Residual Learning for Image Recognition", authors: ["Kaiming He", "Xiangyu Zhang", "Shaoqing Ren", "Jian Sun"], year: 2016, venue: "CVPR", doi: "10.1109/cvpr.2016.90", dblp: "conf/cvpr/HeZRS16", type: "proceedings-article" };
const RESNET_PREPRINT: FakeWork = { title: RESNET.title, authors: RESNET.authors, year: 2015, venue: "CoRR", arxiv: "1512.03385", dblp: "journals/corr/HeZRS15" };
const GAN: FakeWork = { title: "Generative Adversarial Nets", authors: ["Ian Goodfellow", "Jean Pouget-Abadie", "Mehdi Mirza"], year: 2014, venue: "NIPS", dblp: "conf/nips/GoodfellowPM14" };
const MASK: FakeWork = { title: "Mask R-CNN for Instance Segmentation of Objects", authors: ["Kaiming He", "Georgia Gkioxari"], year: 2017, venue: "ICCV", doi: "10.1109/iccv.2017.322", dblp: "conf/iccv/HeG17", type: "proceedings-article" };
const ADAMW: FakeWork = { title: "Decoupled Weight Decay Regularization", earlier: ["Fixing Weight Decay Regularization in Adam"], authors: ["Ilya Loshchilov", "Frank Hutter"], year: 2017, arxiv: "1711.05101", latest: 3 };
const world = (...more: FakeWork[]) => new FakeRegistries(RESNET, RESNET_PREPRINT, GAN, MASK, ADAMW, ...more);

const entry = (work: FakeWork, changes: Partial<CslItem> & { doi?: string } = {}): CslItem => {
  const { doi, ...rest } = changes;
  return { type: "paper-conference", title: work.title, author: work.authors.map((name) => ({ given: name.slice(0, name.lastIndexOf(" ")), family: name.slice(name.lastIndexOf(" ") + 1) })), issued: { "date-parts": [[work.year]] }, ...(work.venue && { "container-title": work.venue }), ...((doi ?? work.doi) && { DOI: doi ?? work.doi! }), ...rest };
};
const without = (item: CslItem, ...keys: (keyof CslItem)[]) => Object.fromEntries(Object.entries(item).filter(([key]) => !keys.includes(key as keyof CslItem))) as unknown as CslItem;
const identify = (item: CslItem, registries = world()) => settle((known) => deriveIdentity(claimedWork(item), known), registries);
const outcome = (item: CslItem, registries = world()) => { const { verdict, reason } = identify(item, registries); return reason === undefined ? verdict : `${verdict}: ${reason}`; };
const denied = (question: Question & { ask: "agency" }) => answer(question, question.dois.map((doi) => ({ DOI: doi, status: "DOI does not exist" })));
const people = (...names: string[]) => names.map((name) => ({ family: name.split(" ")[1]!, given: name.split(" ")[0]! }));

describe("D-ID, an entry with an identifier", () => {
  test("passes when title, authors and year agree, and names the work", () => {
    const result = identify(entry(RESNET));
    assert.deepEqual([result.verdict, result.resolved, result.flags], ["pass", "doi:10.1109/cvpr.2016.90", []]);
    assert.equal(outcome(entry(RESNET_PREPRINT, { URL: "https://arxiv.org/abs/1512.03385" })), "pass");
  });

  test("a DOI of another work is a conflict, and the right work is found for the reader", () => {
    const result = identify(entry(GAN, { doi: MASK.doi! }));
    assert.deepEqual([result.verdict, result.reason, result.suggestion?.ids[0]], ["fail", "identifier_conflict", "dblp:conf/nips/GoodfellowPM14"]);
    assert.equal(outcome(entry(RESNET, { doi: MASK.doi! })), "fail: identifier_conflict", "also when the authors overlap");
  });

  test("a publisher may file each formula of a title twice, and people write it once", () => {
    const work: FakeWork = { title: "The Mod k Chromatic Index of Graphs is O(k)", authors: ["Fabio Botler", "Lucas Colucci"], year: 2023, venue: "Journal of Graph Theory", doi: "10.1002/jgt.22866", filed: { crossref: "The mod k $k$ chromatic index of graphs is O(k) $O(k)$", openalex: "The mod k k chromatic index of graphs is O ( k ) O(k)" } };
    for (const title of ["The mod $k$ chromatic index of graphs is $O(k)$", work.title, work.filed!.crossref, work.filed!.openalex]) {
      for (const item of [entry(work, { title }), without(entry(work, { title }), "DOI")]) assert.deepEqual([outcome(item, world(work)), identify(item, world(work)).flags], ["pass", []], JSON.stringify(item));
    }
    assert.equal(outcome(entry(work, { title: "The mod $m$ chromatic index of graphs is $O(m)$" }), world(work)), "fail: title_mismatch");
    const collider: FakeWork = { title: "Production of W Bosons in p p Collisions", authors: ["Ada Mass"], year: 2015, venue: "Physical Review D", doi: "10.1103/physrevd.1.1" };
    assert.equal(outcome(entry(collider, { title: "Production of {W} Bosons in $pp$ Collisions" }), world(collider)), "pass");
  });

  test("a short DOI counts for the DOI behind it", () => {
    const known = () => new FakeRegistries({ ...RESNET, aliases: ["10/gfgzf7"] }, { ...MASK, aliases: ["10/fn3bmr"] });
    for (const doi of ["10/gfgzf7", "10/GFGZF7", "https://doi.org/10/gfgzf7", "doi:10/gfgzf7"]) {
      const result = identify(entry(RESNET, { doi }), known());
      assert.deepEqual([result.verdict, result.resolved, result.stated], ["pass", `doi:${RESNET.doi}`, [RESNET.doi]], doi);
    }
    assert.equal(outcome(entry(RESNET, { doi: "10/fn3bmr" }), known()), "fail: identifier_conflict", "of another work");
    assert.equal(outcome({ ...without(entry(RESNET), "DOI"), URL: "https://doi.org/10/fn3bmr" }, known()), "fail: identifier_conflict");
    assert.equal(outcome(entry(RESNET, { doi: "10/zzzzz9" }), known()), "fail: identifier_not_found");
    assert.equal(outcome({ ...without(entry(RESNET), "DOI"), number: "10/11", note: "10/2016" }, known()), "pass", "an issue or a date is no DOI");
    const registries = known();
    registries.down.add("doi.org");
    assert.equal(outcome(entry(RESNET, { doi: "10/gfgzf7" }), registries), "inconclusive: registry_unavailable");
  });

  test("a DOI from before a journal moved to another publisher leads to the work", () => {
    // Crossref lists 10.2307/2582282 of JSTOR only under 10.1057/jors.1986.163. doi.org knows both.
    const [former, article] = ["10.2307/2582282", { ...RESNET, doi: "10.1057/jors.1986.163", aliases: ["10.2307/2582282"], notices: ["retraction"] }];
    const result = identify(entry(RESNET, { doi: former }), new FakeRegistries(article));
    assert.deepEqual([result.verdict, result.resolved], ["pass", "doi:10.1057/jors.1986.163"]);
    assert.equal(outcome(entry(MASK, { doi: former }), new FakeRegistries(article)), "fail: identifier_conflict");
  });

  test("a DOI that does not exist fails, whoever else knows the title", () => {
    const result = identify(entry(RESNET, { doi: "10.1109/cvpr.2016.99999" }));
    assert.deepEqual([result.verdict, result.reason, result.suggestion?.ids[0]], ["fail", "identifier_not_found", "doi:10.1109/cvpr.2016.90"]);
    assert.equal(outcome(entry(ADAMW, { URL: "https://arxiv.org/abs/2399.99999" })), "fail: identifier_not_found");
  });

  test("the reason names the field that is wrong", () => {
    assert.equal(outcome(entry(RESNET, { author: people("Yoshua Bengio", "Yann LeCun") })), "fail: author_mismatch");
    assert.equal(outcome(entry(RESNET, { author: entry(RESNET).author!.toReversed() })), "fail: author_mismatch");
    assert.equal(outcome(entry(RESNET, { issued: { "date-parts": [[2011]] } })), "fail: year_mismatch");
    assert.equal(outcome(entry(RESNET, { title: "Deep Residual Learning for Speech Recognition" })), "fail: title_mismatch");
    const renewed: FakeWork = { title: "Normalization of Sampled Count Data", authors: ["Ann Author"], year: 2022, venue: "bioRxiv", doi: "10.1101/2022.05.06.490859", type: "posted-content" };
    assert.deepEqual(identify(entry(renewed, { issued: { "date-parts": [[2026]] } }), new FakeRegistries(renewed)).flags, ["year_differs"], "a preprint can have a new version every year");
    assert.equal(outcome(entry(renewed, { issued: { "date-parts": [[2019]] } }), new FakeRegistries(renewed)), "fail: year_mismatch", "but none before the first one");
  });

  test("the right people in another order: publishers mix up lists, too, so that takes a second witness", () => {
    // As Crossref has it; PubMed and the article itself begin with Keogh.
    const stroke: FakeWork = { title: "Validation of the CHADS2 clinical prediction rule to predict ischaemic stroke", authors: ["Emma Wallace", "Ciara Dillon", "Borislav Dimitrov", "Tom Fahey", "Claire Keogh"], year: 2011, venue: "Thrombosis and Haemostasis", doi: "10.1160/th11-02-0061" };
    const cited = entry(stroke, { author: people("Claire Keogh", "Emma Wallace", "Ciara Dillon", "Borislav Dimitrov", "Tom Fahey") });
    for (const item of [cited, without(cited, "DOI")]) {
      assert.equal(outcome(item, new FakeRegistries(stroke)), "inconclusive: ambiguous_match", "OpenAlex has its list from Crossref");
      assert.equal(outcome(item, new FakeRegistries({ ...stroke, dblp: "journals/x/1" })), "fail: author_mismatch");
      const { doi: _, ...elsewhere } = { ...stroke, authors: stroke.authors.toReversed(), dblp: "journals/x/1", openalex: { unknown: true } };
      assert.equal(outcome(item, new FakeRegistries(stroke, elsewhere)), "inconclusive: ambiguous_match", "two registries with an order each of their own");
    }
    assert.equal(outcome({ ...cited, author: [...cited.author!.slice(0, 4), ...people("Ann Other")] }, new FakeRegistries(stroke)), "fail: author_mismatch", "other people are another matter");
    assert.equal(outcome(entry({ ...GAN, authors: GAN.authors.toReversed() })), "fail: author_mismatch", "DBLP and OpenAlex");
    assert.equal(outcome(entry({ ...GAN, authors: GAN.authors.toReversed() }), new FakeRegistries({ ...GAN, openalex: { unknown: true } })), "inconclusive: ambiguous_match", "DBLP alone");
    // The paper arXiv:1206.6404 begins with Tamar. DBLP and OpenAlex have the list that somebody typed into arXiv.
    const uploaded: FakeWork = { title: "Policy Gradients with Variance Related Risk Criteria", authors: ["Dotan Castro", "Aviv Tamar", "Shie Mannor"], year: 2012, venue: "ICML", dblp: "conf/icml/CastroTM12", arxiv: "1206.6404" };
    assert.equal(outcome(entry({ ...uploaded, authors: ["Aviv Tamar", "Dotan Castro", "Shie Mannor"] }), new FakeRegistries(uploaded)), "inconclusive: ambiguous_match");
  });

  test("small differences pass with a flag", () => {
    assert.deepEqual(identify(entry(RESNET, { issued: { "date-parts": [[2017]] } })).flags, ["year_differs"]);
    assert.deepEqual(identify(entry(RESNET, { author: entry(RESNET).author!.slice(0, 2) })).flags, ["authors_incomplete"]);
    assert.deepEqual(identify(entry(RESNET, { author: [...entry(RESNET).author!.slice(0, 1), { literal: "others" }] })).flags, []);
    assert.deepEqual(identify(entry(RESNET, { "container-title": "Journal of Theoretical Biology" })).flags, ["venue_differs"]);
    assert.deepEqual(identify(without(entry(RESNET), "title")).flags, ["title_missing"]);
    assert.deepEqual(identify(entry(RESNET, { author: people("Kaiming He", "Xiangyu Zhang", "Shaoqing Ren", "John Sun") })).flags, ["author_names_differ"]);
    const short: FakeWork = { ...RESNET, authors: RESNET.authors.slice(0, 2) };
    assert.deepEqual(identify(without(entry(short), "DOI"), new FakeRegistries({ ...RESNET, dblp: "conf/cvpr/1" }, { ...short, year: 2017, doi: "10.1000/short", dblp: "conf/cvpr/2" })).flags, [], "one record has the year, the other one these authors");
  });

  test("a book is cited by its editors or its authors, and in the year of one of its printings", () => {
    const book: FakeWork = { title: "Handbook of the Psychology of Aging", authors: ["Ann Author", "Bob Writer"], editors: ["James Birren"], year: 1990, doi: "10.1016/c2009-0-1", type: "book" };
    const cited = (changes: Partial<CslItem>, kind = "book") => { const { verdict, reason, flags } = identify({ ...without(entry(book), "author"), type: kind, ...changes }, new FakeRegistries(book)); return [verdict, reason, ...flags]; };
    assert.deepEqual(cited({ editor: people("James Birren") }), ["pass", undefined]);
    assert.deepEqual(cited({ author: people("James Birren") }), ["pass", undefined]);
    assert.deepEqual(cited({ author: people("Ann Author", "Bob Writer") }), ["pass", undefined]);
    assert.deepEqual(cited({ author: people("Carla Third") }), ["fail", "author_mismatch"]);
    for (const kind of ["book", "article-journal"]) assert.deepEqual(cited({ editor: people("James Birren"), issued: { "date-parts": [[2006]] } }, kind), ["pass", undefined, "year_differs"], kind);
  });

  test("a DOI of another agency is read where doi.org hands it on to", () => {
    const article: FakeWork = { title: "Seismic Velocity Structure beneath the Japan Trench", authors: ["Hiro Tanaka", "Yuki Sato"], year: 2008, venue: "Earth, Planets and Space", doi: "10.5047/eps.2008.1", agency: "JaLC", openalex: { unknown: true } };
    assert.equal(outcome(entry(article), new FakeRegistries(article)), "pass");
    assert.equal(outcome(entry(article, { author: people("Ken Mori") }), new FakeRegistries(article)), "fail: author_mismatch");
    const registries = new FakeRegistries(article);
    const mute = { answer: (question: Question) => (question.ask === "csl" ? answer(question, "<html>", { type: "text/html" }) : registries.answer(question)) } as FakeRegistries;
    assert.equal(outcome(entry(article), mute), "inconclusive: registry_unavailable");
  });

  test("a year or a co-author confirmed by another registry is not an error", () => {
    const deposit = { ...RESNET, authors: RESNET.authors.slice(0, 1), year: 2019, dblp: undefined } as unknown as FakeWork;
    delete (deposit as { dblp?: string }).dblp;
    const registries = new FakeRegistries(deposit, { ...RESNET, doi: undefined, openalex: { unknown: true } } as unknown as FakeWork);
    assert.equal(outcome(entry(RESNET), registries), "pass");
    assert.deepEqual(identify(entry(RESNET), registries).flags, ["year_differs"], "but the record of its DOI says something else, and the reader is told");
    registries.down.add("dblp");
    assert.equal(outcome(entry(RESNET), registries), "inconclusive: registry_unavailable");
  });

  test("people cite an article by the year in which it came out online, and some publishers put that into its DOI", () => {
    const cited = (doi: string, printed: number, year: number) => { const work: FakeWork = { title: RESNET.title, authors: RESNET.authors, venue: "Journal of Things", doi, year: printed }; const { verdict, flags } = identify(entry(work, { issued: { "date-parts": [[year]] } }), new FakeRegistries(work)); return [verdict, ...flags]; };
    for (const doi of ["10.3934/dcdss.2020138", "10.1016/j.jeconom.2020.04.040", "10.1016/j.aim.2020.109795", "10.1109/tnnls.2020.3208313"]) {
      for (const year of [2020, 2021]) assert.deepEqual(cited(doi, 2023, year), ["pass", "year_differs"], doi);
      assert.deepEqual([cited(doi, 2023, 2019), cited(doi, 2023, 2025)], [["fail"], ["fail"]], doi);
    }
    // The year of submission, which nobody cites, and digits that only look like a year.
    for (const doi of ["10.1515/forum-2020-0292", "10.1038/s41586-020-2020-7"]) assert.deepEqual(cited(doi, 2023, 2020), ["fail"], doi);
  });

  test("a DOI whose record names neither a title nor authors confirms nothing", () => {
    // Every third random DOI of PLOS is one of a figure or a table; issues of journals have DOIs, too.
    const figure = { title: "", authors: [], year: 2022, venue: "PLoS ONE", doi: "10.1371/journal.pone.0262185.t008", type: "component", openalex: { unknown: true } } satisfies FakeWork;
    const invented = entry({ ...figure, title: "Hierarchical Token Routing for Sparse Vision Transformers", authors: ["Jane Smith", "John Doe"] }, { type: "article-journal" });
    for (const item of [invented, without(invented, "author")]) assert.equal(outcome(item, world(figure)), "fail: identifier_conflict");
    assert.equal(outcome(invented, world({ ...figure, authors: ["Jane Smith", "John Doe"] })), "inconclusive: ambiguous_match", "the title is still nobody's");
    assert.equal(outcome({ type: "article-journal", DOI: figure.doi }, world(figure)), "pass", "an entry that says nothing else claims nothing else");
  });

  test("the DOI of another work with the same title is a conflict, whoever confirms the title", () => {
    const namesake: FakeWork = { title: GAN.title, authors: ["Carla Third", "Dan Fourth"], year: 2019, venue: "Journal of Theoretical Biology", doi: "10.1000/namesake" };
    const cited = entry(GAN, { doi: namesake.doi! });
    for (const works of [[GAN, namesake], [GAN, { ...namesake, year: GAN.year }], [GAN, { ...namesake, venue: GAN.venue! }], [{ ...GAN, doi: "10.1000/gan" }, namesake], [{ ...GAN, doi: "10.1000/gan" }, { ...namesake, year: GAN.year, venue: GAN.venue! }]] as FakeWork[][]) {
      const result = identify(cited, new FakeRegistries(...works));
      assert.deepEqual([result.verdict, result.reason, result.resolved], ["fail", "identifier_conflict", undefined]);
      assert.deepEqual(result.suggestion?.authors.length, GAN.authors.length);
    }
    const preprint: FakeWork = { title: GAN.title, authors: namesake.authors, year: 2019, venue: "CoRR", arxiv: "1901.00001" };
    assert.equal(outcome(entry(GAN, { URL: "https://arxiv.org/abs/1901.00001" }), new FakeRegistries(GAN, preprint)), "fail: identifier_conflict");
    const deposit: FakeWork = { ...namesake, year: GAN.year, venue: GAN.venue! };
    const result = identify(cited, new FakeRegistries(GAN, deposit));
    assert.deepEqual([result.verdict, result.flags], ["pass", ["author_names_differ"]], "the same place and year: a careless deposit, not another work");
  });

  test("a DOI in the address of a publisher's page counts without what the publisher appends to it", () => {
    const [doi, longer] = ["10.1101/2020.06.11.145862", "10.1002/9781444305036.ch2"];
    const works = [{ ...MASK, doi }, { ...RESNET, doi: longer }] as const;
    const at = (work: FakeWork, URL: string) => outcome({ ...without(entry(work), "DOI"), URL }, new FakeRegistries(...works));
    for (const end of ["", "v1", "v1.full", "v1.full.pdf", "v2.full-text", "v1.supplementary-material?versioned=true", ".full.pdf+html"]) assert.equal(at(works[0], `https://www.biorxiv.org/content/${doi}${end}`), "pass", end);
    for (const end of ["", "/summary", "/full", "/pdf", ".pdf", "/meta", "/6137722", "&type=printable", "/suppl_file/si_001.pdf", "#abstract"]) assert.equal(at(works[1], `https://publisher.example/doi/${longer}${end}`), "pass", end);
    assert.equal(at(works[0], `https://publisher.example/doi/${longer}/full`), "fail: identifier_conflict", "the page of another work");
    assert.equal(at(works[0], "https://publisher.example/10.1000/nobody-registered-this"), "pass", "an address nobody can read is no identifier");
    const registries = new FakeRegistries(...works);
    registries.down.add("doi.org");
    assert.equal(outcome({ ...without(entry(works[0]), "DOI"), URL: `https://www.biorxiv.org/content/${doi}v1` }, registries), "inconclusive: registry_unavailable");
  });

  test("the DOI of the volume does not identify the chapter, and does not convict it", () => {
    const volume: FakeWork = { title: "Pseudo-Differential Operators: Partial Differential Equations and Time-Frequency Analysis", authors: ["Luigi Rodino"], year: 2007, doi: "10.1090/fic/052", type: "book" };
    const chapter: FakeWork = { title: "Why Use the S-Transform in Practice", authors: ["Robert Stockwell"], year: 2007, venue: volume.title, doi: "10.1090/fic/052/12", type: "book-chapter" };
    const cited = { ...entry(chapter, { doi: volume.doi! }), type: "chapter" };
    const known = identify(cited, new FakeRegistries(volume, chapter));
    assert.deepEqual([known.verdict, known.resolved], ["pass", `doi:${chapter.doi}`]);
    assert.ok(known.comparisons.some(({ work }) => work.ids[0] === `doi:${volume.doi}`), "the reader sees whose the DOI is");
    assert.equal(outcome(cited, new FakeRegistries(volume)), "inconclusive: no_independent_record");
    assert.equal(outcome({ ...cited, "container-title": "Another Collection of Essays on Transforms" }, new FakeRegistries(volume)), "fail: identifier_conflict");
  });

  test("nor does the DOI of a chapter convict the book", () => {
    const book: FakeWork = { title: "A Companion to California History", authors: ["William Deverell", "David Igler"], year: 2013, doi: "10.1002/9781444305036", type: "book" };
    const chapter: FakeWork = { title: "Rereading and Redeeming the Golden State", authors: ["Glen Gendzel"], year: 2008, venue: book.title, doi: "10.1002/9781444305036.ch2", type: "book-chapter" };
    const cited = { ...entry(book, { doi: chapter.doi! }), type: "book" };
    const known = identify(cited, new FakeRegistries(book, chapter));
    assert.deepEqual([known.verdict, known.resolved], ["pass", `doi:${book.doi}`]);
    assert.equal(outcome(cited, new FakeRegistries(chapter)), "inconclusive: no_independent_record");
    assert.equal(outcome({ ...cited, title: "Another Collection of Essays on Transforms" }, new FakeRegistries(chapter)), "fail: identifier_conflict");
    assert.equal(outcome({ ...cited, type: "chapter" }, new FakeRegistries(chapter)), "fail: identifier_conflict", "a chapter has a title of its own");
  });

  test("a letter that differs at the beginning of a word can be a typo or another word: nobody knows", () => {
    const [work, typo] = [{ ...RESNET, title: "Visualizing Data in Neural Networks" }, "Viualizing Data in Neural Networks"];
    assert.equal(outcome(entry(work, { title: typo }), new FakeRegistries(work)), "inconclusive: ambiguous_match");
    assert.equal(outcome(entry(work, { title: "Visualizing Data in Neutral Networks" }), new FakeRegistries(work)), "inconclusive: ambiguous_match");
    assert.equal(outcome(without(entry(work, { title: typo }), "DOI"), new FakeRegistries(work)), "inconclusive: ambiguous_match");
    assert.equal(outcome(entry(work, { title: "Visualizing Text in Neural Networks" }), new FakeRegistries(work)), "fail: title_mismatch");
  });

  test("a note that is an identifier states one, and one that mentions another work does not", () => {
    const data: FakeWork = { title: "Data from a Study of Masks", authors: ["Somebody Else"], year: 2018, doi: "10.5061/dryad.j1fd7" };
    const cited = (item: CslItem) => outcome(item, new FakeRegistries(RESNET, RESNET_PREPRINT, MASK, data));
    assert.equal(cited(entry(MASK, { note: "Data are available at https://doi.org/10.5061/dryad.j1fd7" })), "pass");
    assert.equal(cited({ ...without(entry(MASK), "DOI"), note: "Data in the Dryad repository, doi:10.5061/dryad.j1fd7" }), "pass");
    assert.equal(cited({ ...without(entry(RESNET), "DOI"), note: "arXiv:1711.05101 [cs]" }), "fail: identifier_not_found");
    assert.equal(cited({ ...without(entry(RESNET_PREPRINT), "DOI"), note: "arXiv: 1512.03385\nCitation Key: he2015" }), "pass");
    assert.equal(cited({ ...without(entry(MASK), "DOI", "title"), note: "Preprint of a talk, see https://doi.org/10.1109/iccv.2017.322" }), "pass", "it fits, and there is nothing else to go by");
  });

  test("an entry with nothing but an identifier passes with flags, unless its text names somebody else", () => {
    const bare = (note?: string) => identify({ type: "document", DOI: RESNET.doi!, ...(note !== undefined && { note }) });
    assert.deepEqual([bare().verdict, bare().flags], ["pass", ["title_missing", "authors_incomplete"]]);
    assert.equal(bare("He et al., Proc. CVPR 770 (2016)").verdict, "pass");
    assert.equal(bare("Deep residual learning for image recognition, 2016").verdict, "pass");
    assert.deepEqual([bare("Goodfellow et al., Adv. NIPS 27, 2672 (2014)").verdict, bare("Goodfellow et al., Adv. NIPS 27, 2672 (2014)").reason], ["fail", "identifier_conflict"]);
    assert.equal(outcome({ type: "document", DOI: "10.1000/none" }), "fail: identifier_not_found");
  });

  test("where doi.org denies a DOI and a registry has a record under it, nobody is believed", () => {
    const registries = world();
    const answer = registries.answer.bind(registries);
    registries.answer = (question) => (question.ask === "agency" ? denied(question) : answer(question));
    assert.equal(outcome(entry(RESNET), registries), "inconclusive: registries_disagree");
    assert.equal(outcome(entry(RESNET, { doi: "10.1000/none" }), registries), "fail: identifier_not_found");
  });

  test("a work that its publisher took back under an empty title is still the cited work", () => {
    const emptied: FakeWork = { ...RESNET, title: "ARTICLE WITHDRAWN", authors: [] };
    assert.deepEqual([outcome(entry(RESNET), new FakeRegistries(emptied)), identify(entry(RESNET), new FakeRegistries(emptied)).flags], ["pass", ["title_variant", "authors_incomplete"]]);
  });

  test("an identifier and a title are enough where nobody names authors", () => {
    const { author: _, ...anonymous } = entry(RESNET);
    const result = identify(anonymous);
    assert.deepEqual([result.verdict, result.flags], ["pass", ["authors_incomplete"]]);
    const { doi: __, ...untitled } = RESNET;
    assert.equal(outcome(without(anonymous, "DOI"), new FakeRegistries(untitled as FakeWork)), "inconclusive: ambiguous_match", "a title alone is not");
  });

  test("a preprint renamed in a later version is still the same work", () => {
    const renamed = entry(ADAMW, { title: ADAMW.earlier![0]!, URL: "https://arxiv.org/abs/1711.05101v1" });
    const result = identify(renamed);
    assert.deepEqual([result.verdict, result.flags], ["pass", ["title_variant"]]);
    const registries = world();
    registries.down.add("arxiv");
    assert.equal(outcome(renamed, registries), "inconclusive: registry_unavailable");
  });

  test("a preprint is cited with the authors that the cited version had", () => {
    // As in arXiv:1711.00225: between two versions one author left the list and one appeared under another name.
    const preprint: FakeWork = { title: "The Multiset Dimension of Small Graphs", authors: ["Rin Simanjuntak", "Presli Siagian", "Tomas Vetrik"], firstAuthors: ["Rin Simanjuntak", "Tomas Vetrik", "Presli Mulia"], latest: 2, year: 2017, venue: "CoRR", arxiv: "1711.00225", dblp: "journals/corr/abs-1711-00225" };
    const cited = entry({ ...preprint, authors: preprint.firstAuthors! }, { URL: "https://arxiv.org/abs/1711.00225" });
    for (const item of [cited, without(cited, "URL")]) {
      const { verdict, flags } = identify(item, new FakeRegistries(preprint));
      assert.deepEqual([verdict, flags], ["pass", ["author_names_differ"]]);
      assert.equal(outcome({ ...item, author: people("Rin Simanjuntak", "Tomas Vetrik", "Eva Third") }, new FakeRegistries(preprint)), "fail: author_mismatch");
      const silentArxiv = new FakeRegistries(preprint);
      silentArxiv.down.add("arxiv");
      assert.equal(outcome(item, silentArxiv), "inconclusive: registry_unavailable");
    }
  });

  test("a preprint that got a new title before it was published is one work with the article", () => {
    // INSPIRE keeps the first title of a preprint and adds the DOI of the article.
    const [first, last] = ["Tip of the Red Giant Branch Bounds on the Axion Coupling Revisited", "Impact of Simultaneous Stellar Modeling Uncertainties on the Tip of the Red Giant Branch"];
    const preprint: FakeWork = { title: last, earlier: [first], latest: 2, authors: ["Mitchell Dennis", "Jeremy Sakstein"], year: 2023, venue: "CoRR", arxiv: "2305.03113" };
    const article: FakeWork = { title: last, authors: preprint.authors, year: 2025, venue: "Physics of the Dark Universe", doi: "10.1016/j.dark.2025.1" };
    const cited = { ...entry(preprint, { title: first, doi: article.doi! }), "container-title": "Phys. Dark Univ.", archive: "arXiv", archive_location: "2305.03113" };
    assert.equal(outcome(cited, new FakeRegistries(preprint, article)), "pass");
    assert.equal(outcome(cited, new FakeRegistries(preprint, { ...article, title: "Something Else about Dark Stars and Their Seismology" })), "fail: identifier_conflict");
    assert.equal(outcome(cited, new FakeRegistries(preprint, { ...article, authors: ["Eva Third"] })), "fail: identifier_conflict");
  });

  test("a preprint renamed for publication is not taken for another work, a sibling with another title is", () => {
    const published: FakeWork = { title: "Counterfactual Invariance to Spurious Correlations in Text Classification", authors: ["Victor Veitch", "Alexander Amour"], year: 2021, venue: "NeurIPS", dblp: "conf/nips/VeitchA21" };
    const preprint: FakeWork = { ...published, title: "Counterfactual Invariance to Spurious Correlations: Why and How to Pass Stress Tests", venue: "CoRR", arxiv: "2106.00545", dblp: "journals/corr/abs-2106-00545" };
    const sibling: FakeWork = { ...preprint, title: "Adapting Text Embeddings for Causal Inference" };
    const cited = { ...without(entry(published), "DOI"), URL: "https://arxiv.org/abs/2106.00545" };
    assert.equal(outcome(cited, new FakeRegistries(published, preprint)), "inconclusive: ambiguous_match");
    assert.equal(outcome(cited, new FakeRegistries(published, sibling)), "fail: identifier_conflict");
    const article: FakeWork = { ...published, title: "Counterfactual Invariance to Spurious Things in the Training of Classifiers", doi: "10.1000/other", dblp: "conf/nips/VeitchA21b" };
    assert.equal(outcome(entry(published, { doi: "10.1000/other" }), new FakeRegistries(published, article)), "fail: identifier_conflict", "an article is not renamed for publication");
    for (const [title, other] of [["On the Size of a Graph", "On the Use of a Net"], ["Attention", "Visual Attention"]] as const) {
      const works = [{ ...published, title }, { ...preprint, title: other }] as const;
      assert.equal(outcome({ ...cited, title }, new FakeRegistries(...works)), "fail: identifier_conflict", `${title}: too little in common`);
      const [article, both] = [{ ...works[0], doi: "10.1000/article" }, { ...cited, title, DOI: "10.1000/article" }];
      assert.equal(outcome(both, new FakeRegistries(article, works[1])), "fail: identifier_conflict", "nor do two identifiers help");
      assert.equal(outcome(both, new FakeRegistries(article, { ...works[1], publishedDoi: article.doi })), "pass", "but a registry that says that they are one work does");
    }
  });

  test("the DOI of the second part is wrong for the first part", () => {
    const [first, second] = ["I", "II"].map((part): FakeWork => ({ title: `Regularity of Weak Solutions in Many Dimensions, Part ${part}`, authors: ["Ann Author", "Bob Writer"], year: 2010, venue: "Acta Mathematica", doi: `10.1000/part-${part.length}` })) as [FakeWork, FakeWork];
    const cited = entry(first, { doi: second.doi! });
    const result = identify(cited, new FakeRegistries(first, second));
    assert.deepEqual([result.verdict, result.reason, result.suggestion?.ids[0]], ["fail", "identifier_conflict", "doi:10.1000/part-1"]);
    const { doi: _, ...unregistered } = first;
    assert.equal(outcome(cited, new FakeRegistries({ ...unregistered, dblp: "journals/acta/1" }, second)), "inconclusive: ambiguous_match", "a registry without a DOI cannot say whose the DOI is");
  });

  test("the identifier of another paper by the same people is wrong, however much the titles have in common", () => {
    const preprint = (title: string, arxiv: string): FakeWork => ({ title: `Learning to Rank ${title} with Neural Networks`, authors: ["Ann Author", "Bob Writer"], year: 2020, venue: "CoRR", arxiv, dblp: `journals/corr/${arxiv}` });
    const [documents, passages] = [preprint("Documents", "2001.00001"), preprint("Passages", "2002.00002")];
    const cited = entry(documents, { URL: "https://arxiv.org/abs/2002.00002" });
    const { verdict, reason, suggestion } = identify(cited, new FakeRegistries(documents, passages));
    assert.deepEqual([verdict, reason, suggestion?.ids[0]], ["fail", "identifier_conflict", "arxiv:2001.00001"]);
    // The preprint may be the first form of the article, or another paper. Nobody knows unless arXiv has the DOI.
    const { arxiv: _, ...article }: FakeWork = { ...passages, venue: "Journal of Things", doi: "10.1000/passages", dblp: "journals/things/1" };
    const mixed = entry(article, { title: documents.title });
    assert.equal(outcome(mixed, new FakeRegistries(documents, article)), "inconclusive: ambiguous_match");
    const renamed = identify(mixed, new FakeRegistries({ ...documents, publishedDoi: article.doi! }, article));
    assert.deepEqual([renamed.verdict, renamed.resolved, renamed.flags], ["pass", "doi:10.1000/passages", ["title_variant"]]);
  });

  test("an article that is cited under the title of its preprint is not accused", () => {
    // As arXiv:2203.00267: the registries have the last title alone, arXiv has the first one and the DOI.
    const article: FakeWork = { title: "Scale Evolution of T-odd Gluon Distributions at Small x", authors: ["Daniel Boer", "Jian Zhou"], year: 2022, venue: "Physical Review D", doi: "10.1103/physrevd.105.096017" };
    const preprint: FakeWork = { title: "Energy Evolution of T-odd Gluon Distributions at Small x", authors: article.authors, year: 2020, arxiv: "2003.00267", publishedDoi: article.doi!, openalex: { unknown: true } };
    const cited = entry(article, { title: preprint.title });
    for (const item of [cited, without(cited, "DOI")]) {
      const { verdict, flags, resolved } = identify(item, new FakeRegistries(article, preprint));
      assert.deepEqual([verdict, flags, resolved], ["pass", ["title_variant"], "doi:10.1103/physrevd.105.096017"]);
      const { publishedDoi: _, ...unlinked } = preprint;
      assert.equal(outcome(item, new FakeRegistries(article, unlinked)), "inconclusive: ambiguous_match");
      assert.equal(outcome(item, new FakeRegistries(article, { ...preprint, authors: ["Eva Third"] })), "fail: title_mismatch");
      const silentArxiv = new FakeRegistries(article, preprint);
      silentArxiv.down.add("arxiv");
      assert.equal(outcome(item, silentArxiv), "inconclusive: registry_unavailable");
    }
  });

  test("an identifier that leads to an old work of the same people is wrong, even if nobody knows the cited title", () => {
    const early: FakeWork = { title: "An Early Work about Something Else", authors: GAN.authors, year: 2001, venue: "Nature", doi: "10.1000/early" };
    const cited = entry(GAN, { doi: early.doi!, title: "A Title that No Registry Has Ever Seen" });
    assert.equal(outcome(cited, new FakeRegistries(early)), "fail: identifier_conflict");
    assert.equal(outcome(cited, new FakeRegistries({ ...early, year: 2014 })), "inconclusive: ambiguous_match", "in the same year it can be a translated title");
  });

  test("arXiv itself decides where DataCite is silent or has not heard of the preprint yet", () => {
    const preprint = entry(RESNET_PREPRINT, { URL: "https://arxiv.org/abs/1512.03385" });
    const registries = world();
    registries.down.add("datacite");
    assert.equal(outcome(preprint, registries), "pass");
    assert.equal(outcome({ ...preprint, URL: "https://arxiv.org/abs/2399.99999" }, registries), "fail: identifier_not_found");
    registries.down.add("arxiv");
    assert.equal(outcome({ ...preprint, URL: "https://arxiv.org/abs/2399.99999" }, registries), "inconclusive: registry_unavailable");
  });

  test("every identifier of the entry has to belong to the work", () => {
    assert.equal(outcome(entry(RESNET, { URL: "https://arxiv.org/abs/1512.03385" })), "pass");
    assert.equal(outcome(entry(RESNET, { URL: "https://arxiv.org/abs/1711.05101" })), "fail: identifier_conflict");
  });

  test("of several identifiers that disagree each one is judged, whatever their order, and one that nobody answered for leaves the entry open", () => {
    // The first deposit has a wrong year, and another registry confirms the entry. The second is of another work.
    const paper: FakeWork = { title: "Gradient Estimation with Stochastic Softmax Tricks", authors: ["Max Author", "Ann Writer"], year: 2020, venue: "NeurIPS", dblp: "conf/nips/AuthorW20" };
    const { dblp: _, ...deposit }: FakeWork = { ...paper, year: 2010, doi: "10.1000/deposit" };
    const registries = () => new FakeRegistries(paper, deposit, MASK);
    const cited = (...dois: string[]): CslItem => ({ ...entry(paper), DOI: dois[0]!, ...(dois[1] && { URL: `https://doi.org/${dois[1]}` }) });
    assert.equal(outcome(cited(deposit.doi!), registries()), "pass");
    for (const dois of [[deposit.doi!, MASK.doi!], [MASK.doi!, deposit.doi!]]) assert.equal(outcome(cited(...dois), registries()), "fail: identifier_conflict", dois.join());
    const known = registries();
    const unread = { answer: (question: Question) => ("dois" in question && question.dois.includes(MASK.doi!) ? silent(question) : known.answer(question)) } as FakeRegistries;
    for (const dois of [[deposit.doi!, MASK.doi!], [MASK.doi!, deposit.doi!]]) assert.equal(outcome(cited(...dois), unread), "inconclusive: registry_unavailable", dois.join());
  });

  test("a printed reference whose title nobody could find in it is searched for the registered one", () => {
    const printed = (text: string, ...names: string[]): CslItem => ({ type: "article", author: people(...names), issued: { "date-parts": [[2016]] }, DOI: RESNET.doi!, note: text });
    const byOthers = printed("K. He, X. Zhang, C. Third, Deep residual learning for image recognition, in: CVPR, 2016, doi:10.1109/cvpr.2016.90", "Kaiming He", "Xiangyu Zhang", "Carl Third");
    assert.equal(outcome(byOthers), "fail: author_mismatch", "it is the work, and its authors are wrong");
    const complete = identify(printed("K. He et al., Deep residual learning for image recognition, doi:10.1109/cvpr.2016.90", "Kaiming He"));
    assert.deepEqual([complete.verdict, complete.flags], ["pass", ["authors_incomplete"]], "the title is not missing");
    assert.deepEqual(identify(printed("K. He, X. Zhang, S. Ren, J. Sun, Proc. CVPR (2016), doi:10.1109/cvpr.2016.90", ...RESNET.authors)).flags, ["title_missing"]);
    assert.equal(outcome(printed("C. Third, Growing roses in sandy soil, doi:10.1109/cvpr.2016.90", "Carl Third")), "fail: identifier_conflict");
  });

  test("without a title nobody knows which of two works is cited", () => {
    // Lists of physicists have no titles, and some of their items hold two works.
    const [nameless, untitled] = [without(entry(RESNET), "title", "author"), without(entry(RESNET), "title")];
    const twin: FakeWork = { ...RESNET, title: "Identity Mappings in Deep Residual Networks", doi: "10.1007/twin", dblp: "conf/eccv/HeZRS16", venue: "ECCV" };
    for (const item of [nameless, untitled]) assert.equal(outcome({ ...item, URL: "https://arxiv.org/abs/1512.03385" }), "pass", "the article and its preprint");
    assert.equal(outcome({ ...nameless, URL: "https://arxiv.org/abs/1711.05101" }), "inconclusive: ambiguous_match");
    assert.equal(outcome({ ...untitled, URL: "https://doi.org/10.1007/twin" }, world(twin)), "inconclusive: ambiguous_match", "two papers of the same people");
    const renamed: FakeWork = { ...RESNET_PREPRINT, title: "Going Deeper with Shortcuts", arxiv: "1512.00001", publishedDoi: RESNET.doi! };
    assert.equal(outcome({ ...untitled, URL: "https://arxiv.org/abs/1512.00001" }, world(renamed)), "pass", "arXiv knows the article");
  });

  test("when the registry of a DOI is silent nobody knows", () => {
    const registries = world();
    for (const name of ["doi.org", "crossref", "datacite"]) registries.down.add(name);
    assert.equal(outcome(entry(RESNET), registries), "inconclusive: registry_unavailable");
    const onlyAgency = world();
    onlyAgency.down.add("doi.org");
    assert.equal(outcome(entry(RESNET), onlyAgency), "pass", "a record proves that the DOI exists");
    assert.equal(outcome(entry(RESNET, { doi: "10.1109/none" }), onlyAgency), "inconclusive: registry_unavailable", "only doi.org can say that it does not");
    for (const reason of ["offline", "timeout"] as const) assert.equal(outcome(entry(RESNET), { answer: (question: Question) => (question.ask === "dois" ? silent(question, reason) : world().answer(question)) } as FakeRegistries), `inconclusive: ${reason}`, "and the reader learns why");
  });
});

describe("D-ID, an entry without an identifier", () => {
  const bare = (work: FakeWork, changes: Partial<CslItem> = {}) => without(entry(work, changes), "DOI");

  test("passes when a registry knows the title with these authors and this year", () => {
    const result = identify(bare(GAN));
    assert.deepEqual([result.verdict, result.resolved], ["pass", "dblp:conf/nips/GoodfellowPM14"]);
    assert.equal(identify(bare(RESNET)).resolved, "doi:10.1109/cvpr.2016.90");
    assert.equal(identify(bare(RESNET_PREPRINT)).resolved, "arxiv:1512.03385", "the version that the entry describes");
  });

  test("Crossref is slow, and is not asked when DBLP or OpenAlex agrees in every field", () => {
    const paper: FakeWork = { title: "Oscillatory Activity Induced by a Visual Search Task", authors: ["Ann Author", "Bob Writer"], year: 2007, venue: "Journal of Odd Things", doi: "10.1000/odd" };
    for (const work of [GAN, paper]) {
      const registries = world(paper);
      const isAsked = (changes: Partial<CslItem> = {}) => { registries.asked.length = 0; assert.equal(identify(bare(work, changes), registries).verdict, "pass"); return registries.asked.some((question) => "registry" in question && question.registry === "crossref"); };
      assert.equal(isAsked(), false, work.title);
      assert.equal(isAsked({ issued: { "date-parts": [[work.year + 1]] } }), true, "another registry may have the year of the entry");
    }
  });

  test("a copy in a repository is not where a retraction is filed, so a record with a DOI is looked for", () => {
    const paper: FakeWork = { title: "Regressive Developmental Disorder in Children", authors: ["Ann Author", "Bob Writer"], year: 1998, venue: "The Journal", doi: "10.1000/withdrawn", openalex: { unknown: true } };
    const { doi: _, ...copy } = paper;
    const cited = identify(bare(paper), new FakeRegistries({ ...copy, openalex: {} }, paper));
    assert.deepEqual([cited.verdict, cited.resolved], ["pass", "doi:10.1000/withdrawn"]);
  });

  test("OpenAlex takes titles apart in its own way, so it gets them as they are written", () => {
    const { doi: _, ...paper }: FakeWork = { title: "What You Shouldn't Expect of NeuroVault.org at 0.3 Tesla", authors: ["Ann Author", "Bob Writer"], year: 2012, venue: "Journal of Odd Things" };
    const registries = new FakeRegistries(paper, { ...paper, title: `Whom to Believe if Nobody Knows ${paper.title}, and Whom to Ask about Everything Else` });
    const cited = identify(bare(paper), registries);
    assert.deepEqual([cited.verdict, cited.reason, cited.resolved], ["pass", undefined, "openalex:W1"]);
    for (const question of registries.asked) if (question.ask === "title") assert.equal(question.words, question.registry === "openalex" ? paper.title : "what you shouldnt expect of neurovault org at 0 3 tesla", `${question.registry} gets the bare words`);
    assert.deepEqual(registries.asked.filter(({ ask }) => ask === "openalex").map((question) => "id" in question && question.id), ["W1"], "works with another title are not looked at");
    const halfway = { answer: (question: Question) => (question.ask === "openalex" ? silent(question) : registries.answer(question)) } as FakeRegistries;
    assert.equal(outcome(bare(paper), halfway), "inconclusive: registry_unavailable", "a name without its record is no answer");
  });

  test("a preprint cited by its title is looked for where preprints are", () => {
    const preprint: FakeWork = { title: "Residual Resistivity of the Heavy-Fermion Metal CeCoIn5", authors: ["Ann Author", "Bob Writer"], year: 2012, venue: "arXiv", arxiv: "1206.2315", openalex: { unknown: true } };
    const cited = { ...bare(preprint), "container-title": "arXiv preprint" };
    const registries = new FakeRegistries(preprint);
    assert.deepEqual([outcome(cited, registries), identify(cited, registries).resolved], ["pass", "arxiv:1206.2315"]);
    assert.equal(outcome({ ...cited, title: "Hierarchical Token Routing for Sparse Vision Transformers" }, registries), "fail: not_found");
    registries.down.add("arxiv");
    assert.equal(outcome(cited, registries), "inconclusive: registry_unavailable");
    registries.asked.length = 0;
    for (const place of ["bioRxiv", "Corrosion Science"]) identify({ ...cited, "container-title": place }, registries);
    assert.ok(registries.asked.every((question) => requestFor(question).registry !== "arxiv"), "and nothing else is");
  });

  test("where a registry finds too many works it is asked for those of the author", () => {
    const others = Array.from({ length: 30 }, (_, i): FakeWork => ({ title: "Long Short-Term Memory in Practice", authors: [`Eva Number${i}`, "Ann O'Neil"], year: 1997, venue: "Journal of Odd Things" }));
    const paper: FakeWork = { title: "Long Short-Term Memory in Practice", authors: ["Ann Author", "Bob Writer"], year: 1997, venue: "Journal of Odd Things" };
    const registries = new FakeRegistries(...others, paper);
    assert.equal(outcome(bare(paper), registries), "pass");
    assert.equal(outcome(bare(paper, { author: people("Ann Author", "Bob Writer", "Eva Third") }), registries), "fail: author_mismatch");
    // Crossref has `O'Neil` and `O\u2019Neil`, OpenAlex both too, and no spelling finds them all.
    assert.equal(outcome(bare(paper, { author: people("Ann O'Neil") }), registries), "inconclusive: ambiguous_match", "what is not found under one spelling can be there under another");
  });

  test("a preprint can be cited by the year of a later version, a paper not by that of its preprint", () => {
    const preprint: FakeWork = { title: "Sketching for First Order Methods with Little Bandwidth", authors: ["Ann Author", "Bob Writer"], year: 2019, venue: "CoRR", arxiv: "1901.00001", dblp: "journals/corr/abs-1901-00001" };
    const cited = (changes: Partial<CslItem>) => identify(bare(preprint, { issued: { "date-parts": [[2022]] }, ...changes }), new FakeRegistries(preprint));
    assert.deepEqual([cited({ type: "article", "container-title": "arXiv preprint" }).verdict, cited({ type: "article", "container-title": "arXiv preprint" }).flags], ["pass", ["year_differs"]]);
    assert.equal(cited({ "container-title": "ICML" }).reason, "year_mismatch");
  });

  test("no registry is asked for nothing", () => {
    for (const title of ["Glauben", "\"", "Attention, Please", "\\ \" \\"]) {
      const registries = world();
      identify({ ...bare(GAN), title }, registries);
      for (const question of registries.asked) assert.ok(question.ask !== "title" || /[\p{L}\p{N}]/u.test(question.words), JSON.stringify(question));
    }
  });

  test("a dictionary entry under the same title is not the work", () => {
    const dictionary: FakeWork = { title: "Basic Local Alignment Search Tool", authors: [], year: 2020, venue: "Definitions", doi: "10.1000/definition" };
    assert.equal(outcome({ ...bare(dictionary, { author: people("Ann Author"), issued: { "date-parts": [[2001]] } }), "container-title": "Bioinformatics" }, new FakeRegistries(dictionary)), "fail: not_found");
  });

  test("a real title with other authors is a chimera", () => {
    const registries = world();
    const result = identify(bare(RESNET, { author: people("Yoshua Bengio", "Yann LeCun") }), registries);
    assert.deepEqual([result.verdict, result.reason, result.suggestion?.ids[0]], ["fail", "author_mismatch", "doi:10.1109/cvpr.2016.90"]);
    assert.ok(registries.asked.every((question) => question.ask !== "title" || question.words.split(" ").length === 6), "a title that is found needs no search for its halves");
  });

  test("not found is said only when every registry that would know the work said no", () => {
    const invented = bare({ title: "Hierarchical Token Routing for Sparse Vision Transformers", authors: ["Kaiming He", "Jian Sun"], year: 2022, venue: "NeurIPS" });
    assert.equal(outcome(invented), "fail: not_found");
    for (const name of ["dblp", "crossref"]) {
      const registries = world();
      registries.down.add(name);
      assert.equal(outcome(invented, registries), "inconclusive: registry_unavailable", name);
    }
    const elsewhere = { ...invented, type: "article-journal", "container-title": "Journal of Wood Science" };
    assert.equal(outcome(elsewhere), "fail: not_found");
    const registries = world();
    registries.down.add("openalex");
    assert.equal(outcome(elsewhere, registries), "inconclusive: registry_unavailable", "DBLP does not index this journal, so OpenAlex has to answer");
    assert.equal(outcome(invented, registries), "fail: not_found", "but it has all papers of this conference");
    // DBLP lacks 29 of the 95 papers of JMLR 9 (2008), "Visualizing Data using t-SNE" among them, and they have no DOI.
    const jmlr = { ...invented, type: "article-journal", "container-title": "Journal of Machine Learning Research" };
    assert.deepEqual([outcome(jmlr, registries), outcome(jmlr)], ["inconclusive: registry_unavailable", "fail: not_found"]);
    // OpenAlex named a work with this title, and did not show its record.
    const known = new FakeRegistries({ title: invented.title!, authors: ["Kaiming He", "Jian Sun"], year: 2022, venue: "Journal of Wood Science" });
    assert.equal(outcome(elsewhere, { answer: (question: Question) => (question.ask === "openalex" || (question.ask === "title" && question.registry === "crossref") ? silent(question) : known.answer(question)) } as FakeRegistries), "inconclusive: registry_unavailable");
    const cutOff = { answer: (question: Question) => (question.ask === "openalex" ? silent(question) : question.ask === "title" && question.registry === "crossref" ? world().answer(question) : known.answer(question)) } as FakeRegistries;
    assert.equal(outcome(elsewhere, cutOff), "inconclusive: registry_unavailable", "also if Crossref knows nothing");
  });

  test("a slip in the title does not hide the work from DBLP, which wants every word", () => {
    const paper: FakeWork = { title: "Gradient Estimation with Stochastic Softmax Tricks", authors: ["Max Author", "Ann Writer"], year: 2020, venue: "NeurIPS", dblp: "conf/nips/AuthorW20" };
    const cited = (title: string, changes: Partial<CslItem> = {}) => identify({ ...bare(paper, changes), title }, new FakeRegistries(paper));
    const slip = cited("Gradient Estimation with Stochsatic Softmax Tricks");
    assert.deepEqual([slip.verdict, slip.flags, slip.resolved], ["pass", ["title_variant"], "dblp:conf/nips/AuthorW20"]);
    const other = cited("Gradient Descent with Stochastic Softmax Tricks");
    assert.deepEqual([other.verdict, other.reason, other.suggestion?.titles], ["fail", "title_mismatch", [paper.title]], "and the reader learns which work was meant");
    const unknown = "Gradient Descent with Hierarchical Token Routing";
    assert.equal(cited(unknown).reason, "not_found");
    const registries = new FakeRegistries(paper);
    const tired = { answer: (question: Question) => (question.ask === "title" && question.words.toLowerCase() !== unknown.toLowerCase() ? silent(question) : registries.answer(question)) } as FakeRegistries;
    assert.equal(outcome(bare(paper, { title: unknown }), tired), "inconclusive: registry_unavailable", "not without an answer to this question, too");
    assert.equal(cited("Gradient Descent with Stochastic Softmax Tricks", { author: people("Eva Somebody") }).reason, "not_found");
  });

  test("nor from OpenAlex, which wants them in their order as well", () => {
    const paper: FakeWork = { title: "Oscillatory Activity Induced by a Visual Search Task in Humans", authors: ["Ann Author", "Bob Writer"], year: 2007, venue: "Journal of Odd Things" };
    const cited = (title: string) => identify({ ...entry(paper), type: "article-journal", title }, new FakeRegistries(paper));
    assert.deepEqual([cited(paper.title).verdict, cited("Oscillatory Activity Inducd by a Visual Search Task in Humans").verdict], ["pass", "pass"]);
    assert.equal(cited("Oscillatory Activity Observed after Hierarchical Token Routing").reason, "not_found");
  });

  test("a title that DBLP finds too often is looked up with its author, and never called absent on a cut list", () => {
    const namesakes = Array.from({ length: 120 }, (_, i): FakeWork => ({ title: "All You Need Is Attention and More", authors: [`Author Number${i}`], year: 2020, venue: "NeurIPS", dblp: `conf/nips/${i}` }));
    const registries = new FakeRegistries(...namesakes);
    assert.equal(outcome(bare(namesakes[115]!), registries), "pass");
    const nobody = without(bare({ ...namesakes[0]!, title: "All You Need Is Attention" }), "author");
    assert.equal(outcome({ ...nobody, author: [{ literal: "Some Consortium" }] }, registries), "inconclusive: ambiguous_match");
  });

  test("nor is a work with a slip in its title called absent because the list for half of the title was cut", () => {
    const paper: FakeWork = { title: "Gradient Estimation with Stochastic Softmax Tricks", authors: ["Max Author", "Ann Writer"], year: 2020, venue: "NeurIPS", dblp: "conf/nips/AuthorW20" };
    const others = Array.from({ length: 120 }, (_, i): FakeWork => ({ title: `Gradient Estimation with Number${i} Unrelated Routing Tokens Everywhere`, authors: ["Max Author"], year: 2001, venue: "NeurIPS", dblp: `conf/nips/${i}` }));
    const cited = bare(paper, { title: "Gradient Estimation with Stochsatic Softmax Tricks" });
    assert.equal(outcome(cited, new FakeRegistries(paper)), "pass", "the work alone");
    assert.equal(outcome(cited, new FakeRegistries(...others, paper)), "inconclusive: ambiguous_match", "the same work behind a hundred others");
  });

  test("under titles of one or two words there is always something by a namesake, so the place has to agree", () => {
    const record: FakeWork = { title: "Editorial", authors: ["Richard Smith"], year: 1997, venue: "Journal of Philosophy of Education", doi: "10.1111/1467-9752.00051" };
    const cited = (venue?: string) => outcome(bare({ ...record, ...(venue ? { venue } : {}) }), new FakeRegistries(record));
    assert.deepEqual([cited("Nature"), cited(), outcome(without(bare(record), "container-title"), new FakeRegistries(record))], ["inconclusive: ambiguous_match", "pass", "inconclusive: ambiguous_match"]);
    assert.equal(outcome(entry(record, { doi: record.doi! }), new FakeRegistries({ ...record, venue: "J. Phil. Educ. (Oxford)" })), "pass", "with a DOI there is no doubt");
    const book: FakeWork = { title: "Statistical Mechanics", authors: ["Kerson Huang"], year: 1987, doi: "10.1000/huang", type: "book" };
    assert.equal(outcome({ type: "book", title: book.title, author: people("Kerson Huang"), issued: { "date-parts": [[1987]] } }, new FakeRegistries(book)), "pass", "books have no place but their title");
  });

  test("works that indexes often miss are never reported as not found", () => {
    const base = { title: "A Thoroughly Unindexed Piece of Writing", author: people("Ann Author"), issued: { "date-parts": [[2015]] } };
    for (const item of [{ ...base, type: "book" }, { ...base, type: "thesis" }, { ...base, type: "report" }, { ...base, type: "webpage" }, { ...base, type: "paper-conference", "container-title": "NeurIPS Workshop on Rare Things" }, { ...base, type: "article-journal", issued: { "date-parts": [[1961]] } }, { ...base, type: "article-journal", issued: { "date-parts": [[2026]] } }, { ...base, type: "article-journal", title: "О неиндексируемых работах в математике" }, { ...base, type: "article-journal", title: "Short Title" },
      // Journals in other languages are indexed far worse, and a title in the wrong encoding is no English either.
      { ...base, type: "article-journal", title: "Razvoj školskog sustava u Hrvatskoj nakon rata" }, { ...base, type: "article-journal", title: "La evaluación de la lectura en la escuela primaria" }, { ...base, type: "article-journal", title: "Skolens rolle for barn med lærevansker i Norge" }, { ...base, type: "article-journal", title: "Î ðàñïðåäåëåíèè ïðîñòûõ ÷èñåë" }]) {
      assert.equal(outcome(item), "inconclusive: no_independent_record", JSON.stringify(item));
    }
    assert.equal(outcome({ type: "book" }), "inconclusive: no_identifier");
  });

  test("a title that the author of the entry translated is not one that registries have", () => {
    const paper = bare({ title: "Time-frequency Filtering Analysis and Improvement in the S Domain", authors: ["Dan Wang"], year: 2015, venue: "Journal of Odd Things" });
    assert.equal(outcome(paper), "fail: not_found");
    for (const item of [{ ...paper, note: "(in Chinese)" }, { ...paper, note: "Vol. 3\nin Russian." }, { ...paper, title: `${paper.title} (in Japanese)` }]) assert.equal(outcome(item), "inconclusive: no_independent_record", JSON.stringify(item));
    assert.equal(outcome({ ...paper, note: "Best paper in Chinese studies" }), "fail: not_found");
  });

  test("a work that was to appear may be registered years later, or not yet", () => {
    const paper: FakeWork = { title: "The Asymptotic Plancherel Formula for Affine Groups", authors: ["Nathan Chapelier", "James Parkinson"], year: 2026, venue: "Selecta Mathematica", doi: "10.1007/s00029-1" };
    const cited = (year: number, changes: Partial<CslItem>, registries = new FakeRegistries(paper)) => { const { verdict, reason, flags } = identify(bare(paper, { issued: { "date-parts": [[year]] }, ...changes }), registries); return [verdict, reason ?? flags]; };
    assert.deepEqual(cited(2023, {}), ["fail", "year_mismatch"]);
    for (const changes of [{ "container-title": "To appear in Selecta Mathematica" }, { note: "in press" }, { note: "Forthcoming" }, { note: "accepted for publication" }, { note: "Submitted" }]) {
      const [verdict, flags] = cited(2023, changes);
      assert.deepEqual([verdict, (flags as string[]).includes("year_differs")], ["pass", true], JSON.stringify(changes));
      assert.deepEqual(cited(2023, changes, new FakeRegistries(RESNET)), ["inconclusive", "no_independent_record"], "nobody can know it yet");
      assert.deepEqual(cited(2029, changes), ["fail", "year_mismatch"], "a work does not appear before it is written");
    }
  });

  test("where no registry knows the journal, nobody can say that the work does not exist", () => {
    const sibling: FakeWork = { title: "Georg Cantor and the Origins of Transfinite Set Theory", authors: ["Joseph Dauben"], year: 1983, venue: "Scientific American", doi: "10.1038/scientificamerican0683-122" };
    const [lecture, invented] = [{ ...sibling, title: "Georg Cantor and the Battle for Transfinite Set Theory" }, { ...sibling, title: "Hierarchical Token Routing for Sparse Vision Transformers" }];
    const cited = (work: FakeWork, journal: string) => ({ ...bare({ ...work, year: 2004, venue: journal }), type: "article-journal" });
    const registries = new FakeRegistries(sibling);
    assert.deepEqual([lecture, invented].map((work) => outcome(cited(work, "Journal of Odd Things"), registries)), ["fail: title_mismatch", "fail: not_found"]);
    registries.obscure.add("Journal of the ACMS");
    assert.deepEqual([lecture, invented].map((work) => outcome(cited(work, "Journal of the ACMS"), registries)), ["inconclusive: ambiguous_match", "inconclusive: no_independent_record"]);
    const mute = { answer: (question: Question) => (question.ask === "venue" ? silent(question) : registries.answer(question)) } as FakeRegistries;
    assert.equal(outcome(cited(invented, "Journal of Odd Things"), mute), "inconclusive: registry_unavailable");
    registries.asked.length = 0;
    assert.equal(outcome(cited(invented, "Mach.Learn.Sci.Tech."), registries), "fail: not_found");
    assert.ok(registries.asked.some((question) => question.ask === "venue" && question.name === "Mach. Learn. Sci. Tech."), "OpenAlex needs the blanks that INSPIRE leaves out");
    registries.asked.length = 0;
    assert.equal(outcome(cited(invented, "NeurIPS"), registries), "fail: not_found");
    assert.ok(registries.asked.every(({ ask }) => ask !== "venue"), "DBLP has all papers of this conference");
  });

  test("registries need months to index a work, also when a new year has begun", () => {
    const invented = bare({ title: "Hierarchical Token Routing for Sparse Vision Transformers", authors: ["Kaiming He"], year: 2026, venue: "NeurIPS" });
    const askedOn = (at: string) => { const registries = world(); return outcome(invented, { answer: (question: Question) => { const said = registries.answer(question); return { ...said, response: { ...said.response, fetch: { ...said.response.fetch, at } } }; } } as FakeRegistries); };
    assert.deepEqual([askedOn("2026-12-31T00:00:00.000Z"), askedOn("2027-01-15T00:00:00.000Z"), askedOn("2027-07-15T00:00:00.000Z")], ["inconclusive: no_independent_record", "inconclusive: no_independent_record", "fail: not_found"]);
  });

  test("a blog is not a journal, even if the entry says so", () => {
    const post = { type: "article-journal", title: "Language Models are Something of a Multitask Learner", author: people("Alec Radford"), issued: { "date-parts": [[2019]] } };
    assert.equal(outcome({ ...post, "container-title": "OpenAI blog" }), "inconclusive: no_independent_record");
    assert.equal(outcome({ ...post, "container-title": "Journal of Artificial Intelligence Research" }), "fail: not_found");
  });

  test("a review of a book is not the book", () => {
    const review: FakeWork = { title: "Pattern Recognition and Machine Learning", authors: ["Chris Bishop", "Nasser Nasrabadi"], year: 2007, venue: "J. Electronic Imaging", dblp: "journals/jei/BishopN07", openalex: { unknown: true } };
    const book = { ...bare(review), type: "book", issued: { "date-parts": [[2006]] } };
    assert.equal(outcome(book, new FakeRegistries(review)), "inconclusive: no_independent_record");
    assert.equal(outcome({ ...book, type: "article-journal" }, new FakeRegistries(review)), "pass");
  });

  test("a record that differs in one field only is the work, also for short titles and old works", () => {
    const lstm: FakeWork = { title: "Long Short-Term Memory", authors: ["Sepp Hochreiter", "Jurgen Schmidhuber"], year: 1997, venue: "Neural Computation", doi: "10.1162/neco.1997.9.8.1735", dblp: "journals/neco/HochreiterS97" };
    const blast: FakeWork = { title: "Basic Local Alignment Search Tool", authors: ["Stephen Altschul", "Warren Gish"], year: 1990, venue: "Journal of Molecular Biology", doi: "10.1016/blast" };
    const known = () => new FakeRegistries(lstm, blast);
    const article = (work: FakeWork, changes: Partial<CslItem> = {}) => ({ ...bare(work, changes), type: "article-journal" });
    assert.equal(outcome(article(lstm, { issued: { "date-parts": [[2001]] } }), known()), "fail: year_mismatch");
    assert.equal(outcome(article(lstm, { author: people("Sepp Hochreiter", "Jurgen Schmidhuber", "Yoshua Bengio") }), known()), "fail: author_mismatch");
    assert.equal(outcome(article(blast, { author: people("John Hopfield") }), known()), "fail: author_mismatch");
    const report = { ...without(article(lstm, { issued: { "date-parts": [[1995]] } }), "container-title"), type: "report" };
    assert.equal(outcome(report, known()), "inconclusive: ambiguous_match", "this can be the technical report that preceded the article");
    const editorial: FakeWork = { title: "Editorial Introduction", authors: ["Some Editor"], year: 2001, venue: "Nature", doi: "10.1000/editorial" };
    assert.equal(outcome(article(editorial, { author: people("Other Person") }), new FakeRegistries(editorial)), "inconclusive: ambiguous_match", "every issue has one");
    const annual: FakeWork = { title: "Annual Report of the Editor", authors: ["Some Editor"], year: 1990, venue: "Nature", doi: "10.1000/annual" };
    assert.equal(outcome(article(annual, { issued: { "date-parts": [[1980]] } }), new FakeRegistries(annual)), "inconclusive: ambiguous_match", "and every year has one");
    const special: FakeWork = { title: "Introduction to the Special Issue", authors: ["Some Editor"], year: 1991, venue: "IEEE Transactions on Signal Processing", doi: "10.1000/special" };
    assert.equal(outcome({ ...article(special, { author: people("Other Editor") }), "container-title": "IEEE Transactions on Image Processing" }, new FakeRegistries(special)), "inconclusive: ambiguous_match", "another journal of the same family");
    assert.equal(outcome(article(special, { author: people("Other Editor") }), new FakeRegistries(special)), "fail: author_mismatch");
    const silent = known();
    silent.down.add("crossref");
    assert.equal(outcome(article(lstm, { issued: { "date-parts": [[2001]] } }), silent), "inconclusive: registry_unavailable");
  });

  test("copies of a known work under new DOIs neither prove nor disprove it", () => {
    const clone = { ...GAN, year: 2025, doi: "10.65215/abc", dblp: undefined } as unknown as FakeWork;
    delete (clone as { dblp?: string }).dblp;
    assert.equal(outcome(bare(GAN), new FakeRegistries(clone, GAN)), "pass");
    const { suggestion } = identify(bare(GAN), new FakeRegistries(clone));
    assert.equal(suggestion, undefined);
  });
});

describe("D-ID, laws", () => {
  const genuine = [entry(RESNET), entry(RESNET, { URL: "https://arxiv.org/abs/1512.03385" }), without(entry(RESNET), "DOI"), entry(GAN), entry(ADAMW, { title: ADAMW.earlier![0]!, URL: "https://arxiv.org/abs/1711.05101" }), without(entry(MASK), "DOI", "container-title")];

  test("property: silence of any registries never turns a genuine entry into a failure", () => {
    const names = ["doi.org", "crossref", "datacite", "openalex", "dblp", "arxiv"];
    for (const item of genuine) for (let mask = 0; mask < 2 ** names.length; mask++) {
      const registries = world();
      names.forEach((name, i) => { if (mask & (1 << i)) registries.down.add(name); });
      assert.notEqual(identify(item, registries).verdict, "fail", `${JSON.stringify(item)} without ${[...registries.down].join(", ")}`);
    }
  });

  test("property: the verdict follows from the recorded evidence alone", () => {
    const wrong = [entry(GAN, { doi: MASK.doi! }), entry(RESNET, { author: people("Yoshua Bengio") }), without(entry(RESNET, { title: "Shallow Residual Ideas about Nothing at All" }), "DOI")];
    forAll(60, (random) => {
      const item = random.pick([...genuine, ...wrong]);
      const registries = world();
      for (const name of ["doi.org", "crossref", "datacite", "openalex", "dblp", "arxiv"]) if (random.next() < 0.2) registries.down.add(name);
      const first = settle((known) => deriveIdentity(claimedWork(item), known), registries);
      // What a bundle keeps: the responses named as evidence and their bodies.
      const kept = new Answers(first.evidence.map(reread));
      const again = deriveIdentity(claimedWork(item), kept);
      assert.deepEqual([again.verdict, again.reason, again.flags, again.resolved, again.open], [first.verdict, first.reason, first.flags, first.resolved, []]);
    });
  });

  test("while questions are open there is no verdict but inconclusive", () => {
    const claim = claimedWork(entry(GAN, { doi: MASK.doi! }));
    const known = new Answers();
    const registries = world();
    for (let steps = 0; ; steps++) {
      const result = deriveIdentity(claim, known);
      if (result.open.length === 0) { assert.equal(result.verdict, "fail"); assert.ok(steps > 2); break; }
      assert.equal(result.verdict, "inconclusive");
      known.add(registries.answer(result.open[0]!));
    }
  });
});
