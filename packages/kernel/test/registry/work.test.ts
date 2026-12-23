// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type CslItem, claimedWork, cslItem, findArxivId, findDoi, isJournal, sameVenue, venueSeries } from "../../src/registry/index.ts";

describe("identifiers in text", () => {
  test("a DOI is found in every form people write it, in one spelling", () => {
    for (const text of ["10.1145/3292500.3330701", "https://doi.org/10.1145/3292500.3330701", "doi:10.1145/3292500.3330701.", "http://dx.doi.org/10.1145%2F3292500.3330701", "https://dl.acm.org/doi/pdf/10.1145/3292500.3330701", "(DOI 10.1145/3292500.3330701)", "10.1145/3292500.3330701}"]) assert.equal(findDoi(text), "10.1145/3292500.3330701", text);
    assert.equal(findDoi("10.1002/(SICI)1097-0258(19980815/30)17:15/16<1661::AID-SIM968>3.0.CO;2-2"), "10.1002/(sici)1097-0258(19980815/30)17:15/16<1661::aid-sim968>3.0.co;2-2");
    assert.equal(findDoi("https://doi.org/10.1000/x?utm=1"), "10.1000/x");
    assert.equal(findDoi("10.1007/978-3-319-10590-1\\_53"), "10.1007/978-3-319-10590-1_53");
    assert.deepEqual(["(10.1016/0370-2693(85))", "10.1000/m%FCller", "10.1000/100%"].map(findDoi), ["10.1016/0370-2693(85)", "10.1000/m%fcller", "10.1000/100%"], "brackets of its own, and signs that are no UTF-8");
    assert.equal(findDoi("10.1002/(SICI)1097-0258(19980815/30)17:15/16&lt;1661::AID-SIM968&gt;3.0.CO;2-2"), "10.1002/(sici)1097-0258(19980815/30)17:15/16<1661::aid-sim968>3.0.co;2-2");
    for (const text of ["", "10/abcd", "version 10.12/3", "see 10.1145"]) assert.equal(findDoi(text), undefined, text);
    const start = performance.now();
    findDoi(`10.1000/x${")".repeat(100_000)}`);
    assert.ok(performance.now() - start < 500, "whatever stands behind it");
  });

  test("an arXiv ID is found with its version, and a version in an arXiv DOI is not part of the DOI", () => {
    assert.deepEqual(findArxivId("arXiv preprint arXiv:1706.03762v5"), { id: "1706.03762", version: 5 });
    assert.deepEqual(findArxivId("https://arxiv.org/pdf/1706.03762.pdf"), { id: "1706.03762" });
    assert.deepEqual(findArxivId("https://arxiv.org/abs/math.GT/0309136"), { id: "math/0309136" });
    assert.deepEqual(findArxivId("abs/hep-th/9711200"), { id: "hep-th/9711200" });
    assert.deepEqual(findArxivId("10.48550/arXiv.1706.03762v1"), { id: "1706.03762", version: 1 });
    assert.equal(findArxivId("10.1103/1706.0376"), undefined);
    assert.equal(findArxivId("pages 1706.03762"), undefined, "digits alone are not an ID");
    assert.equal(findDoi("10.48550/arXiv.1706.03762v1"), "10.48550/arxiv.1706.03762");
  });
});

describe("CSL-JSON", () => {
  test("only known fields of the expected shape survive", () => {
    const item = cslItem({ type: "journal-article", title: ["A title"], author: [{ family: "Doe", given: "J", affiliation: [] }, { name: "ATLAS" }], issued: { "date-parts": [["2020", 3]] }, "container-title": ["Nature"], abstract: "secret", reference: [], DOI: "10.1/X", volume: 5, page: null, "is-referenced-by-count": 7 });
    assert.deepEqual(item, { type: "article-journal", title: "A title", author: [{ family: "Doe", given: "J" }, { literal: "ATLAS" }], issued: { "date-parts": [[2020, 3]] }, "container-title": "Nature", DOI: "10.1/X", volume: "5" });
    for (const value of [null, [], "x", 3]) assert.throws(() => cslItem(value), /CSL/);
    assert.equal(cslItem({ type: "constructor" }).type, "constructor");
    for (const parts of [[[null]], [[""]], [[0]], [[]], [["soon"]], [null]]) assert.equal(cslItem({ type: "book", issued: { "date-parts": parts } }).issued, undefined, `no year in ${JSON.stringify(parts)}`);
  });

  test("a claimed work is what the entry says, no more", () => {
    const work = claimedWork({
      type: "article", title: "BERT", author: [{ family: "Devlin", given: "Jacob" }, { literal: "others" }], issued: { "date-parts": [[2018]] },
      "container-title": "arXiv preprint arXiv:1810.04805v2", DOI: "10.18653/v1/N19-1423", URL: "https://aclanthology.org/N19-1423/",
    });
    assert.deepEqual(work, {
      dois: ["10.18653/v1/n19-1423", "10.48550/arxiv.1810.04805"], links: [], mentions: [], arxivVersion: 2, title: "BERT", authors: [{ family: "Devlin", given: "Jacob" }], truncated: true, editors: [], year: 2018,
      venue: "arXiv preprint arXiv:1810.04805v2", kind: "preprint",
    });
    assert.deepEqual(claimedWork({ type: "book" }), { dois: [], links: [], mentions: [], authors: [], truncated: false, editors: [], kind: "book" });
  });

  test("a kind and a date are read in the words of CSL, of the registries and of people", () => {
    const kinds: Record<string, string[]> = {
      article: ["article-journal", "article-magazine", "article-newspaper", "review", "journal-article"], conference: ["paper-conference", "speech", "proceedings-article"], book: ["book", "monograph", "edited-book", "reference-book"],
      chapter: ["chapter", "entry-encyclopedia", "entry-dictionary", "book-chapter", "book-section"], thesis: ["thesis", "dissertation"], report: ["report", "report-component"], preprint: ["posted-content"], other: ["dataset", "standard", "journal", "constructor"],
    };
    for (const [kind, types] of Object.entries(kinds)) for (const type of types) assert.equal(claimedWork(cslItem({ type })).kind, kind, type);
    const year = (issued: unknown) => claimedWork(cslItem({ type: "book", issued })).year;
    assert.deepEqual([{ raw: "circa 1998" }, { literal: "Spring 2019" }, { literal: "no date" }, { raw: "12345" }, "2019"].map(year), [1998, 2019, undefined, undefined, undefined]);
  });

  test("an identifier is stated, hidden in an address, or only mentioned", () => {
    const found = (item: Partial<CslItem>) => { const { dois, links, mentions } = claimedWork({ type: "article-journal", ...item }); return [dois, links.map((readings) => readings[0]), mentions]; };
    assert.deepEqual(found({ URL: "https://doi-org.library.example/10.1000/x", note: "DOI: 10.1000/y" }), [["10.1000/x", "10.1000/y"], [], []]);
    assert.deepEqual(found({ URL: "https://publisher.example/doi/10.1000/x/full" }), [[], ["10.1000/x"], []]);
    assert.deepEqual(found({ URL: "https://www.alphaxiv.org/abs/1706.03762" }), [["10.48550/arxiv.1706.03762"], [], []]);
    assert.equal(claimedWork({ type: "book", URL: "https://publisher.example/doi/10.1000/a/b/c/d/e/f/g/h/i/j" }).links[0]!.length, 6, "each reading is a question to doi.org, so their number is limited");
    for (const note of ["arXiv:1706.03762 [cs]", "arXiv preprint arXiv:1706.03762v5", "Preprint available at https://arxiv.org/abs/1706.03762", "Publisher: OUP\narXiv: 1706.03762"]) assert.deepEqual(found({ note }), [["10.48550/arxiv.1706.03762"], [], []], note);
    for (const note of ["Extended abstract; full paper available as arXiv:1706.03762", "Comment on arXiv:1706.03762 by the editors"]) assert.deepEqual(found({ note }), [[], [], ["10.48550/arxiv.1706.03762"]], note);
  });
});

describe("venues", () => {
  test("abbreviations and acronyms name the same venue", () => {
    const pairs: [string, string][] = [
      ["Proc. Natl. Acad. Sci. U.S.A.", "Proceedings of the National Academy of Sciences"], ["NIPS", "Advances in Neural Information Processing Systems 30"], ["NeurIPS", "Neural Information Processing Systems"],
      ["Proceedings of the IEEE Conference on Computer Vision and Pattern Recognition", "2016 IEEE Conference on Computer Vision and Pattern Recognition (CVPR)"], ["CVPR", "2016 IEEE Conference on Computer Vision and Pattern Recognition (CVPR)"],
      ["J. Mach. Learn. Res.", "Journal of Machine Learning Research"], ["Phys. Rev. Lett.", "Physical Review Letters"], ["ICML", "Proceedings of the 37th International Conference on Machine Learning"],
      ["MICCAI", "Medical Image Computing and Computer-Assisted Intervention – MICCAI 2015"], ["CoRR", "arXiv"],
    ];
    for (const [a, b] of pairs) { assert.equal(sameVenue(a, b), true, `${a} / ${b}`); assert.equal(sameVenue(b, a), true, `${b} / ${a}`); }
  });

  test("each big conference is known by its full name, and those with similar names are not taken for it", () => {
    const names: Record<string, string> = {
      arxiv: "Computing Research Repository", neurips: "Advances in Neural Information Processing Systems 30", icml: "Proceedings of the 36th International Conference on Machine Learning", iclr: "9th International Conference on Learning Representations",
      cvpr: "2020 IEEE/CVF Conference on Computer Vision and Pattern Recognition", iccv: "2019 IEEE/CVF International Conference on Computer Vision", eccv: "European Conference on Computer Vision", emnlp: "Proceedings of the 2020 Conference on Empirical Methods in Natural Language Processing",
      naacl: "Proceedings of the 2019 Conference of the North American Chapter of the Association for Computational Linguistics: Human Language Technologies", eacl: "Proceedings of the 16th Conference of the European Chapter of the Association for Computational Linguistics",
      acl: "Proceedings of the 58th Annual Meeting of the Association for Computational Linguistics", tacl: "Transactions of the Association for Computational Linguistics", coling: "Proceedings of the 28th International Conference on Computational Linguistics", aaai: "Proceedings of the AAAI Conference on Artificial Intelligence",
      ijcai: "Proceedings of the Twenty-Ninth International Joint Conference on Artificial Intelligence", kdd: "Proceedings of the 22nd ACM SIGKDD International Conference on Knowledge Discovery and Data Mining", www: "Proceedings of The Web Conference 2020", sigir: "43rd International ACM Conference on Research and Development in Information Retrieval",
      uai: "Proceedings of the Thirty-First Conference on Uncertainty in Artificial Intelligence", aistats: "22nd International Conference on Artificial Intelligence and Statistics", colt: "Proceedings of the 31st Conference On Learning Theory", corl: "Conference on Robot Learning", jmlr: "J. Mach. Learn. Res.", tmlr: "Transactions on Machine Learning Research",
      pami: "IEEE Transactions on Pattern Analysis and Machine Intelligence", chi: "Proceedings of the 2020 Conference on Human Factors in Computing Systems", sigmod: "Proceedings of the 2019 International Conference on Management of Data", vldb: "Proceedings of the VLDB Endowment", icse: "Proceedings of the 40th International Conference on Software Engineering",
      osdi: "12th USENIX Symposium on Operating Systems Design and Implementation", sosp: "Proceedings of the 26th Symposium on Operating Systems Principles", "usenix-security": "28th USENIX Security Symposium", ccs: "Proceedings of the 2016 ACM SIGSAC Conference on Computer and Communications Security", stoc: "Proceedings of the 49th Annual ACM SIGACT Symposium on Theory of Computing",
      focs: "2017 IEEE 58th Annual Symposium on Foundations of Computer Science", siggraph: "ACM SIGGRAPH 2019 Talks", icra: "2018 IEEE International Conference on Robotics and Automation (ICRA)", interspeech: "Interspeech 2019",
    };
    for (const [series, name] of Object.entries(names)) assert.equal(venueSeries(name), series, name);
    for (const name of ["Asian Conference on Machine Learning", "European Conference on Machine Learning", "International Conference on Machine Learning and Applications", "Pacific-Asia Conference on Knowledge Discovery and Data Mining", "Chinese National Conference on Computational Linguistics", "International Conference on Computational Linguistics and Intelligent Text Processing",
      "International Conference on Software Engineering and Knowledge Engineering", "International Conference on Robotics and Automation Engineering", "International Conference on Computer Vision Theory and Applications", "Asian Conference on Computer Vision"]) assert.equal(venueSeries(name), undefined, name);
  });

  test("other venues are told apart", () => {
    for (const [a, b] of [["Nature", "Science"], ["ICML", "Advances in Neural Information Processing Systems"], ["Physical Review Letters", "Journal of Machine Learning Research"], ["Nature", "Nature Communications"], ["ML Digest", "Modern Languages"], ["IEEE Transactions on Image Processing", "IEEE Transactions on Signal Processing"], ["Journal of Applied Physics", "Journal of Applied Psychology"], ["J. Appl. Phys.", "Journal of Applied Psychology"], ["Oral Science", "Moral Science"]]) assert.equal(sameVenue(a!, b!), false, `${a} / ${b}`);
  });

  test("a journal found under a name is the one that was meant only if its own name is no longer", () => {
    // What OpenAlex finds for each name. It knows abbreviations and former names as well.
    for (const [name, journal] of [["Phys. Rev. Lett.", "Physical Review Letters"], ["JHEP", "Journal of High Energy Physics"], ["PNAS", "Proceedings of the National Academy of Sciences"], ["Proceedings of the IEEE", "Proceedings of the IEEE"], ["Nature", "Nature"], ["Proceedings of the National Academy of Sciences of the United States of America", "Proceedings of the National Academy of Sciences"], ["Transactions on Image Processing", "IEEE Transactions on Image Processing"]] as const) assert.ok(isJournal(journal, name), name);
    for (const [name, journal] of [["World Health Organization", "Bulletin of the World Health Organization"], ["World Health Organization", "World Health Organization eBooks"], ["Nature", "Nature Communications"], ["PNAS", "PNAS Nexus"], ["Journal of the ACMS", "Journal of the ACM"], ["Proceedings", "Proceedings of the Physical Society"]] as const) assert.ok(!isJournal(journal, name), journal);
  });

  test("the numbers that ACM gives to works without a DOI are not DOIs", () => {
    assert.equal(findDoi("10.5555/1953048.2078195"), undefined);
    assert.deepEqual(claimedWork(cslItem({ type: "article-journal", title: "Scikit-learn", DOI: "10.5555/1953048.2078195" })).dois, []);
  });
});
