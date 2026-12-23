// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { bibEntry, bibKey } from "../../src/document/bibtex.ts";
import { UNICODE_LATEX } from "../../src/document/latex.ts";
import { Random, forAll } from "../support/random.ts";

const paper = {
  type: "article-journal", title: "Why Language Models <i>Hallucinate</i> &amp; how GPT-4 and mRNA help", author: [{ family: "Kalai", given: "Adam Tauman" }, { family: "Müller", given: "Jörg", "non-dropping-particle": "von" }],
  "container-title": ["Journal of AI & Society"], volume: "12", issue: "3", page: "101-117", issued: { "date-parts": [[2025, 9, 4]] }, publisher: "ACME",
};

describe("BibTeX", () => {
  test("a journal article: fixed fields, names, protected capitals, ASCII only", () => {
    assert.equal(bibEntry("doi:10.1000/a_b", "kalai2025language", paper).tex, `@article{kalai2025language,
  author = {Kalai, Adam Tauman and von M{\\"{u}}ller, J{\\"{o}}rg},
  title = {Why Language Models Hallucinate \\& how {GPT-4} and {mRNA} help},
  journal = {Journal of AI \\& Society},
  volume = {12},
  number = {3},
  pages = {101--117},
  publisher = {ACME},
  year = {2025},
  doi = {10.1000/a_b},
  url = {https://doi.org/10.1000/a_b},
}
`);
  });

  test("styles change the case of titles, and cannot reach a letter that LaTeX writes by name: \\mathbb{r} is no \\mathbb{R}", () => {
    const title = (value: string) => /title = \{(.*)\},\n/.exec(bibEntry("doi:10.1000/x", "k", { type: "book", title: value }).tex)![1]!;
    assert.equal(title("Learning ℝ-valued functions"), "Learning {{\\ensuremath{\\mathbb{R}}}-valued} functions");
    assert.equal(title("On 汉字 and é"), "On {{\\keraiaU{6C49}}{\\keraiaU{5B57}}} and {\\'{e}}");
    // BibTeX leaves alone what stands in braces, unless a command follows the brace at once.
    for (const [c, command] of UNICODE_LATEX) if (command.startsWith("\\ensuremath")) assert.match(title(`a ${c}b`), /^a \{(?!\\).*\}$/, c);
  });

  test("numbers of a volume, an issue and pages stay as the registry wrote them", () => {
    const { tex } = bibEntry("doi:10.1000/x", "k", { type: "article-journal", title: "T", volume: "1_2", issue: "15_suppl", page: "10^3-10^4" });
    assert.match(tex, /volume = \{1\\_2\},\n {2}number = \{15\\_suppl\},\n {2}pages = \{10\{\\textasciicircum\{\}\}3--10\{\\textasciicircum\{\}\}4\}/);
  });

  test("types follow the table of the spec", () => {
    const type = (csl: string, id = "doi:10.1000/x") => /^@(\w+)/.exec(bibEntry(id as "doi:10.1000/x", "k", { type: csl, title: "T" }).tex)![1];
    assert.deepEqual(["article-journal", "journal-article", "paper-conference", "book", "chapter", "thesis", "report", "webpage", "dataset"].map((csl) => type(csl)), ["article", "article", "inproceedings", "book", "incollection", "phdthesis", "techreport", "misc", "misc"]);
    assert.equal(type("article-journal", "arxiv:2509.04664"), "misc");
  });

  test("an arXiv preprint and a web page", () => {
    const preprint = bibEntry("arxiv:2509.04664", "kalai2025language", { type: "article", title: "T", publisher: "arXiv" }).tex;
    assert.match(preprint, /eprint = \{2509\.04664\},\n {2}archivePrefix = \{arXiv\},\n {2}url = \{https:\/\/arxiv\.org\/abs\/2509\.04664\}/);
    assert.doesNotMatch(preprint, /publisher/);
    const page = bibEntry("url:https://example.org/a%20b?x=1&y=2#part", "example", { type: "webpage", title: "Page" }, "2026-12-03").tex;
    assert.match(page, /howpublished = \{\\url\{https:\/\/example\.org\/a%20b\?x=1&y=2\}\},\n {2}note = \{Accessed 2026-12-03\}/);
  });

  test("editors of books only, and a link only to the web", () => {
    const entry = (type: string, URL?: string) => bibEntry("isbn:9780262033848" as "doi:10.1000/x", "k", { type, title: "T", editor: [{ family: "Li", given: "A" }], URL }).tex;
    assert.deepEqual(["book", "chapter", "paper-conference", "article-journal", "report"].map((type) => entry(type).includes("editor = {Li, A}")), [true, true, false, false, false]);
    assert.match(entry("book", "HTTPS://example.org/a#b"), /url = \{HTTPS:\/\/example\.org\/a\}/);
    for (const url of ["javascript:alert(1)", "ftp://example.org/x", "file:///etc/passwd"]) assert.doesNotMatch(entry("book", url), /url = /, url);
  });

  test("a title of any length and script makes an entry", () => {
    const { tex, missing } = bibEntry("doi:10.1000/x", "k", { type: "article", title: "字".repeat(200_000) });
    assert.deepEqual([missing, tex.split("\\keraiaU{5B57}").length], [["5B57"], 200_001]);
  });

  test("keys: family name, year, first word that means something", () => {
    const key = (csl: object, taken: string[] = []) => bibKey(csl, new Set(taken));
    assert.equal(key(paper), "kalai2025language");
    assert.equal(key(paper, ["kalai2025language"]), "kalai2025languageb");
    assert.equal(key(paper, ["kalai2025language", "kalai2025languageb"]), "kalai2025languagec");
    assert.equal(key({ title: "The 3D world", author: [{ literal: "Übergrößen-Träger GmbH" }] }), "ubergroßentragergmbh3d".replace("ß", "ss"));
    assert.equal(key({ title: "2001: A Space Odyssey" }), "x2001");
    assert.equal(key({ title: "дом", publisher: "" }), "x");
    assert.equal(key({ title: "What is it", publisher: "OECD" }), "oecdit");
    assert.equal(key({ title: "How to do", editor: [{ family: "Li" }] }), "lihow", "of small words only the first one");
    assert.deepEqual([999, 1000, 2999, 3000].map((year) => key({ title: "Works", issued: { "date-parts": [[year]] } })), ["works", "x1000works", "x2999works", "works"]);
  });

  test("a hostile record cannot leave its field", () => {
    const hostile = ["}, note = {x", "\\input{/etc/passwd}", "a} @misc{evil, title={b", "%", "\\", "{", "\"", "\u202e", "#1", "a and b, c", "</i><i", "&lt;i&gt;", "\n\n@comment{", "$x$", "~", "\ud800"];
    const random = new Random(5);
    forAll(300, () => {
      const pick = () => Array.from({ length: random.int(1, 3) }, () => random.pick(hostile)).join(random.pick(["", " "]));
      const { tex } = bibEntry(`doi:10.1000/${pick()}` as "doi:10.1000/x", "key", {
        type: "paper-conference", title: pick(), author: [{ family: pick(), given: pick() }, { literal: pick() }], "container-title": pick(), page: pick(), volume: pick(), publisher: pick(), URL: pick(), issued: { "date-parts": [[2020]] },
      });
      assert.match(tex, /^[\n -~]*$/, "ASCII only");
      // BibTeX counts every brace, escaped or not; so must this test.
      let depth = 0;
      for (const [i, c] of [...tex].entries()) {
        depth += c === "{" ? 1 : c === "}" ? -1 : 0;
        assert.ok(depth > 0 || i < tex.indexOf("{") || i >= tex.length - 2, `the entry ends early: ${tex}`);
      }
      assert.equal(depth, 0, tex);
      assert.equal(tex.match(/^@/gm)!.length, 1);
      for (const line of tex.trimEnd().split("\n").slice(1, -1)) assert.match(line, /^ {2}[a-zA-Z]+ = \{.*\},$/);
      assert.doesNotMatch(tex, /\\(?:input|write|def|cite)\b/);
      const authors = /author = \{(.*)\},\n/.exec(tex)?.[1] ?? "";
      let level = 0;
      const outside = [...authors].filter((c) => { level += c === "{" ? 1 : c === "}" ? -1 : 0; return level === 0; }).join("");
      assert.ok(outside.split(" and ").length <= 2, `a name became two: ${authors}`);
    });
  });
});
