// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { bibtexToCsl, latexToText, parseBibtex, parseNames, readBibliography } from "../src/index.ts";
import { secondsOf } from "./support/time.ts";

const only = (text: string) => { const { entries, problems } = parseBibtex(text); assert.deepEqual(problems, []); assert.equal(entries.length, 1); return entries[0]!; };
const fields = (text: string) => Object.fromEntries(only(text).fields);
const csl = (text: string) => bibtexToCsl(only(text));

describe("BibTeX", () => {
  test("reads braces, quotes, numbers, macros and their concatenation", () => {
    const text = `@string{ nips = "Neural Information Processing Systems" }
@STRING(vol = {Volume })
@InProceedings{vaswani:2017/a+b,
  title = {Attention {Is} All {{You}} Need},
  booktitle = "Advances in " # nips # { 30},
  Year = 2017, month = dec # "~4",
  note = "a {"}quoted{"} word", pages={5998--6008},
}`;
    const entry = only(text);
    assert.deepEqual([entry.type, entry.key, entry.line], ["inproceedings", "vaswani:2017/a+b", 3]);
    assert.deepEqual(Object.fromEntries(entry.fields), { title: "Attention {Is} All {{You}} Need", booktitle: "Advances in Neural Information Processing Systems 30", year: "2017", month: "December~4", note: 'a {"}quoted{"} word', pages: "5998--6008" });
  });

  test("survives what people do to .bib files", () => {
    assert.deepEqual(fields("@article(k, title = {A (b) c}, year = {2001})"), { title: "A (b) c", year: "2001" });
    assert.deepEqual(fields("@article{k,\r\n title = {A}\r\n year = 2001,,\r\n % doi = {10.1000/x},\r\n author = {X, Y}\r\n}"), { title: "A", year: "2001", author: "X, Y" }, "a missing comma and a commented line");
    assert.deepEqual(fields("\ufeff text outside is ignored, like me@example.org or 5% @ home\n@misc{k, title={A}, title = {A}}"), { title: "A" });
    assert.equal(only("@article{title = {No key}, year = 2001}").key, "");
    assert.deepEqual(fields('@article{k, title = "100\\% {\\"o}re", volume = 12}'), { title: '100\\% {\\"o}re', volume: "12" });
    assert.deepEqual(parseBibtex("@comment{jabref-meta: databaseType:bibtex;}\n@preamble{\"\\newcommand{x}\"}\n@book{b, title={T}}"), { entries: [{ type: "book", key: "b", fields: new Map([["title", "T"]]), line: 3 }], problems: [] });
  });

  test("a damaged entry is reported with its line, and the ones after it are read", () => {
    const { entries, problems } = parseBibtex("@article{a, title = {Fine}, year = 2001}\n\n@article{b,\n  title = {Never closed,\n  year = 2002\n}\n\n@article{c, title = {Also fine}}\n@article{d, title = }\n@book{e, title = undefinedmacro}");
    assert.deepEqual(entries.map(({ key, fields }) => [key, fields.get("title")]), [["a", "Fine"], ["b", "Never closed, year = 2002"], ["c", "Also fine"], ["e", "undefinedmacro"]], "BibTeX prints b, too");
    assert.deepEqual(problems.map(({ line, code }) => [line, code]), [[3, "malformed"], [9, "malformed"], [10, "undefined_macro"]]);
    assert.deepEqual(parseBibtex("@article{a, title = {Fine}}\n@article{b, title = {Never closed").problems.map(({ line, code }) => [line, code]), [[2, "unclosed"]]);
  });

  test("fields that a brace too many leaves behind the end of the entry are reported", () => {
    const { entries, problems } = parseBibtex("@article{a, title = {One}},\n  author = {X, Y}, year = 2001\n}\n@article{b, title = {Two}}\n year = 2001 was a good one\n@article{c, title = {Three}}");
    assert.deepEqual([entries.map(({ key }) => key), problems.map(({ line, code }) => [line, code])], [["a", "b", "c"], [[1, "malformed"]]]);
    assert.deepEqual(parseBibtex("@article{a, title = {One}}},\n year = 2001}").problems.map(({ code }) => code), ["malformed"], "or two braces");
  });

  // Compared with what BibTeX 0.99d prints for these files in the style `plain`.
  test("whatever BibTeX prints is read, also an entry of an unknown type, in a comment or in a steering one", () => {
    const paper = "title = {A Paper}, author = {Doe, Ann}, year = 2020";
    const types = ["article-journal", "misc_x", "online1", "article*", "статья", "comment-x", "\narticle", "control", "set", "xdata", "IEEEtranBSTCTL", "@", "misc@comment", "mi\u00a0sc", "mi\u2028sc"];
    const keys = ["k", " k ", "\nk", 'k"1', "k{1", "k(1)", "a=b", "é", "\\k", "k@x{y", "10.1000/x"];
    assert.deepEqual(keys.map((key) => { const { entries, problems } = parseBibtex(`@article{${key}, ${paper}}`); return [entries.map(({ key, fields }) => [key, fields.get("title")]), problems]; }), keys.map((key) => [[[key.trim(), "A Paper"]], []]), "keys end at a comma, a blank or the end of the entry");
    for (const text of [...types.map((type) => `@${type}{k, ${paper}}`), `me@article-x(k, ${paper})`, `@comment{@article{k, ${paper}}}`, `% @article{k, ${paper}}`]) {
      const { entries, problems } = parseBibtex(`${text}\n@book{next, title = {B}}`);
      assert.deepEqual([entries.map(({ key, fields }) => [key, fields.get("title")]), problems], [[["k", "A Paper"], ["next", "B"]], []], text);
    }
  });

  test("of a damaged entry everything is read that BibTeX prints", () => {
    const next = "@book{next, title = {B}}";
    const cases: [string, [string, string | undefined][]][] = [
      // What was read before the damage stays, and reading goes on where it was found.
      [`@article{a, title = {One}, year }\n${next}`, [["a", "One"], ["next", "B"]]], [`@article{a, title = {One}, "x" = 5\n${next}`, [["a", "One"], ["next", "B"]]],
      [`@article{a, note = {x}, title = , url = {see @misc{x, title = {Inner}}}}\n${next}`, [["a", undefined], ["x", "Inner"], ["next", "B"]]],
      [`@article{a, note = {\n@misc{x, title = {Inner}}\n}, title = }\n${next}`, [["a", undefined], ["next", "B"]]],
      [`@article{a, title = {One}, note = {never closed`, [["a", "One"]]], [`@article{a, title = {One}, note = "never closed`, [["a", "One"]]], [`@article{a, title = {One}`, [["a", "One"]]],
    ];
    for (const [text, expected] of cases) {
      const { entries, problems } = parseBibtex(text);
      assert.deepEqual([entries.map(({ key, fields }) => [key, fields.get("title")]), problems.map(({ line, code }) => [line, code])], [expected, [[1, text.includes(next) ? "malformed" : "unclosed"]]], text);
    }
  });

  test("where programs read an entry differently, it is read as BibTeX does, and that is reported", () => {
    const real = "title = {Real Title}, author = {Real, Ann}, year = 2020";
    const read = (text: string) => { const { entries, problems } = parseBibtex(`@book{first, title = {A}}\n${text}`); return [entries[1]!.fields.get("title"), entries[1]!.fields.get("author"), problems.map(({ line, code }) => [line, code])]; };
    // Pandoc takes the backslash for an escape and prints the other title.
    assert.deepEqual(read(`@article{k, note = {\\}, title = {Fake Title}, author = {Fake, Bo}, z = {\\{ }}, ${real}}`), ["Fake Title", "Fake, Bo", Array(3).fill([2, "malformed"])], "the brace, the title and the authors");
    assert.deepEqual(read(`@article{k, ${real}, title = {Fake Title}}`), ["Real Title", "Real, Ann", [[2, "malformed"]]], "BibTeX prints the first of repeated fields, others the last");
    assert.deepEqual(read(`@article{k, title = {Real Title}, author = {Real, Ann}, title = "Real  Title", note = {\\{a, b\\}}}`), ["Real Title", "Real, Ann", []], "no difference, no report");
  });

  test("entries that only steer a style are no references", () => {
    const { entries, problems } = parseBibtex("@IEEEtranBSTCTL{IEEEexample:BSTcontrol, CTLuse_forced_etal = {yes}}\n@control{REVTEX42Control}\n@control{apsrev42Control, author={08}, title={0}}\n@xdata{hub, publisher={P}}\n@misc{a, title={A}}");
    assert.deepEqual([entries.map(({ key }) => key), problems], [["a"], []]);
  });

  test("an entry inherits from its crossref", () => {
    const { entries } = parseBibtex("@inproceedings{p, title={Paper}, crossref={vol}}\n@proceedings{vol, title={The Meeting}, year={2010}, editor={E, F}}");
    assert.deepEqual(Object.fromEntries(entries[0]!.fields), { title: "Paper", crossref: "vol", booktitle: "The Meeting", year: "2010", editor: "E, F" });
    assert.equal(parseBibtex("@misc{a, crossref={b}}\n@misc{b, crossref={a}, year={1}}").entries.length, 2, "a circle ends");
    const [paper] = parseBibtex("@inproceedings{p, title={Paper}, crossref={vol}}\n@proceedings{vol, booktitle={The Meeting}, doi={10.1000/vol}, url={https://x.org/vol}}").entries;
    assert.deepEqual([...paper!.fields.keys()], ["title", "crossref", "booktitle"], "the DOI of a volume is not the one of a paper in it");
    const [chapter] = parseBibtex("@inbook{p, doi={10.1000/x}, crossref={vol}}\n@book{vol, title={The Book}, author={A, B}, doi={10.1000/vol}}").entries;
    assert.deepEqual(Object.fromEntries(chapter!.fields), { doi: "10.1000/x", crossref: "vol", title: "The Book", booktitle: "The Book", author: "A, B" }, "BibTeX prints the title and the authors of the volume where the entry has none");
  });

  test("names that JavaScript gives a meaning to are names like any other", () => {
    for (const name of ["constructor", "toString", "valueOf", "__proto__"]) {
      const { entries: [entry] } = readBibliography({ path: "a.bib", content: `@${name}{k, title = {On \\${name.replaceAll("_", "")}{} and &${name};}, journal = ${name}, ${name} = {x}}\n@article{k, title = {On}}` });
      assert.deepEqual([typeof entry!.csl.type, entry!.csl.title!.replace(/ and .*/, "")], ["string", "On"], name);
    }
  });

  test("hostile input ends, with errors or without", () => {
    for (const text of ["@", "@{", "@a", "@article{", "@article{k,", "@article{k, x", '@article{k, x="', "@string{a=a}@misc{k,t=a#a}", "}".repeat(1000), "{".repeat(100_000), "@misc{".repeat(20_000)]) assert.doesNotThrow(() => parseBibtex(text), text.slice(0, 20));
    let bomb = "@string{a0 = {xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx}}";
    for (let i = 1; i < 60; i++) bomb += `@string{a${i} = a${i - 1} # a${i - 1}}`;
    assert.ok(parseBibtex(`${bomb}@misc{k, title = a59}`).problems.some(({ code }) => code === "too_long"));
  });

  test("the time to read a file grows with its size, whatever is in it", () => {
    const many = (text: string, count = 50_000) => text.repeat(count);
    const texts: Record<string, () => unknown> = {
      "entries that never close": () => parseBibtex(many("@misc{a, t={\n")), "quotes that never close": () => parseBibtex(many('@misc{a, t="{\n')), "comments that never close": () => parseBibtex(many("@comment{ {\n")), "types that never end": () => parseBibtex(`${many("@control{a,\n", 5000)}@${many("a@")}`), macros: () => parseBibtex(many("@string{a=b}\n")),
      "commas in names": () => parseNames(many(",")), "tildes in names": () => parseNames(many("~")), "names": () => parseNames(many("A, B and ")), "blanks in names": () => parseNames(`A${many(" ")}B`), "braces in names": () => parseNames(many("{")),
      "a DOI field": () => csl(`@misc{a, doi={10.1000/x${many(")")}}}`), "accents": () => latexToText(many("\\'{")), "commands": () => latexToText(many("\\a ")), "dollars": () => latexToText(many("$_")),
    };
    for (const [name, read] of Object.entries(texts)) {
      const seconds = secondsOf(read);
      assert.ok(seconds < 3, `${name}: ${seconds} s`);
    }
  });
});

describe("LaTeX in fields", () => {
  test("becomes the text a reader sees", () => {
    // Compared with what TeX prints: of 1,454 real fields with markup only these were read otherwise.
    assert.deepEqual(["Primes $p\\equiv 1\\pmod 4$", "Primes {$p\\equiv 1(\\mod 4)$}", "The \\LaTeXe{} Sources"].map(latexToText), ["Primes p≡1mod4", "Primes p≡1(mod4)", "The LaTeX2e Sources"]);
    const cases: [string, string][] = [
      ['Schr{\\"o}dinger', "Schrödinger"], ['Erd{\\H{o}}s and R\\\'{e}nyi', "Erdős and Rényi"], ["\\'{\\i}ndice", "índice"], ["{\\L}ukasz Kami{\\'n}ski", "Łukasz Kamiński"], ["\\v{S}koda, Gon\\c{c}alves, \\AA ngstr\\\"om", "Škoda, Gonçalves, Ångström"],
      ["{B}ayesian \\emph{ab initio} {\\textbf{text}}", "Bayesian ab initio text"], ["On $\\{0,1\\}$-matrices", "On {0,1}-matrices"], ["\\url{https://x.org/a}", "https://x.org/a"], ["R\\&D at 5\\% \\#1 a\\_b", "R&D at 5% #1 a_b"], ["pages 1--10 --- ``quoted'' text~here", "pages 1–10 — “quoted” text here"],
      ["$\\ell_1$ and $\\alpha$-stable $O(n^2)$", "ℓ1 and α-stable O(n2)"], ["The {\\LaTeX} Companion", "The LaTeX Companion"], ["\\href{https://x.org}{Link}", "Link"], ["na\\\"ive", "naïve"], ["a\\-b \\, c", "ab c"], ["\\unknowncmd{kept}", "kept"],
    ];
    for (const [tex, text] of cases) assert.equal(latexToText(tex), text, tex);
  });
});

describe("names", () => {
  test("in the three forms of BibTeX and in the ones it does not have", () => {
    const cases: [string, unknown][] = [
      ["Ludwig van Beethoven and Knuth, Donald E.", [{ family: "van Beethoven", given: "Ludwig" }, { family: "Knuth", given: "Donald E." }]],
      ["de la Vall{\\'e}e Poussin, Charles and King, Jr., Martin Luther", [{ family: "de la Vallée Poussin", given: "Charles" }, { family: "King", given: "Martin Luther" }]],
      ["{The ATLAS Collaboration} and {OpenAI}", [{ literal: "The ATLAS Collaboration" }, { literal: "OpenAI" }]],
      ["Smith, John and others", [{ family: "Smith", given: "John" }, { literal: "others" }]],
      ["Smith, John and Doe, Jane et al.", [{ family: "Smith", given: "John" }, { family: "Doe", given: "Jane" }, { literal: "others" }]],
      ["John Smith, Jane Doe, Bob Lee", [{ family: "Smith", given: "John" }, { family: "Doe", given: "Jane" }, { family: "Lee", given: "Bob" }]],
      ["Smith, J.; Doe, J.", [{ family: "Smith", given: "J." }, { family: "Doe", given: "J." }]],
      ["Jansen P, Zhang W, de Vries AB", [{ family: "Jansen", given: "P" }, { family: "Zhang", given: "W" }, { family: "de Vries", given: "AB" }]],
      ["Jansen P, Zhang W", [{ family: "Jansen", given: "P" }, { family: "Zhang", given: "W" }]],
      ["Jansen P and Zhang W and others", [{ family: "Jansen", given: "P" }, { family: "Zhang", given: "W" }, { literal: "others" }]],
      ["Smith, J., Doe, K. L., & Lee, P.", [{ family: "Smith", given: "J." }, { family: "Doe", given: "K. L." }, { family: "Lee", given: "P." }]],
      ["Smith, J.A., Doe, K.", [{ family: "Smith", given: "J.A." }, { family: "Doe", given: "K." }]],
      ["John Smith, Jane Doe and Bob Lee", [{ family: "Smith", given: "John" }, { family: "Doe", given: "Jane" }, { family: "Lee", given: "Bob" }]],
      ["Smith, John A.", [{ family: "Smith", given: "John A." }]],
      ["Barnes {and} Noble", [{ family: "Noble", given: "Barnes and" }]],
      ["{Barnes and Noble, Inc.} and Smith, John", [{ literal: "Barnes and Noble, Inc." }, { family: "Smith", given: "John" }]],
      ["{Group \\{A and B\\}; North} and Smith, John", [{ literal: "Group {A and B}; North" }, { family: "Smith", given: "John" }]],
      ["Smith, John, and Doe, Jane", [{ family: "Smith", given: "John" }, { family: "Doe", given: "Jane" }]],
      ["García Márquez, Gabriel José", [{ family: "García Márquez", given: "Gabriel José" }]],
      ["García Márquez, Gabriel José and Smith, John", [{ family: "García Márquez", given: "Gabriel José" }, { family: "Smith", given: "John" }]],
      ["von der Berg, Anna Maria and John Smith", [{ family: "von der Berg", given: "Anna Maria" }, { family: "Smith", given: "John" }]],
      ["Plato", [{ family: "Plato" }]],
      ["", []],
    ];
    for (const [text, expected] of cases) assert.deepEqual(parseNames(text), expected, text);
  });
});

describe("BibTeX as CSL-JSON", () => {
  test("a paper with everything", () => {
    assert.deepEqual(csl(`@inproceedings{devlin-etal-2019-bert, title = "{BERT}: Pre-training", author = "Devlin, Jacob  and\n      Chang, Ming-Wei", booktitle = "Proceedings of {NAACL}", month = jun, year = "2019", publisher = "ACL", url = "https://aclanthology.org/N19-1423/", doi = "10.18653/v1/N19-1423", pages = "4171--4186" }`), {
      type: "paper-conference", title: "BERT: Pre-training", author: [{ family: "Devlin", given: "Jacob" }, { family: "Chang", given: "Ming-Wei" }], "container-title": "Proceedings of NAACL", issued: { "date-parts": [[2019, 6]] }, publisher: "ACL",
      URL: "https://aclanthology.org/N19-1423/", DOI: "10.18653/v1/n19-1423", page: "4171–4186",
    });
    assert.deepEqual(csl("@book{a, editor = {Doe, Jane}, note = {In Russian}, howpublished = {\\url{https://x.org}}}"), { type: "book", editor: [{ family: "Doe", given: "Jane" }], URL: "https://x.org" });
    assert.equal(csl("@book{a, note = {In Russian}}").note, "In Russian");
  });

  test("an arXiv ID is recognised wherever it is written", () => {
    for (const text of [
      "@article{a, title={T}, journal={arXiv preprint arXiv:1706.03762}, year={2017}}", "@article{a, title={T}, journal={CoRR}, volume={abs/1706.03762}, year={2017}}", "@misc{a, title={T}, eprint={1706.03762}, archivePrefix={arXiv}, primaryClass={cs.CL}}",
      "@misc{a, title={T}, eprint={1706.03762}}", "@misc{a, title={T}, howpublished={\\url{https://arxiv.org/abs/1706.03762}}}", "@misc{a, title={T}, note={arXiv:1706.03762}}", "@online{a, title={T}, url={http://arxiv.org/pdf/1706.03762v5}}", "@article{a, title={T}, eprinttype={arxiv}, eprint={arXiv:1706.03762 [cs]}}",
    ]) assert.match(JSON.stringify(csl(text)), /1706\.03762/, text);
    assert.deepEqual([csl("@misc{a, title={T}, eprint={1706.03762}, archivePrefix={arXiv}}").type, csl("@misc{a, title={T}, eprint={29875453}, eprinttype={pubmed}}").archive], ["article", undefined]);
  });

  test("identifiers are taken verbatim, dates in every form", () => {
    assert.equal(csl("@article{a, doi={https://doi.org/10.1007/978-3-319-10590-1\\_53}}").DOI, "10.1007/978-3-319-10590-1_53");
    assert.equal(csl("@article{a, doi={10.1002/(SICI)1097-0258(19980815/30)17:15/16<1661::AID-SIM968>3.0.CO;2-2}}").DOI, "10.1002/(sici)1097-0258(19980815/30)17:15/16<1661::aid-sim968>3.0.co;2-2");
    assert.equal(csl("@article{a, doi={none}}").DOI, undefined);
    assert.deepEqual(["10/gfgzf7", "https://doi.org/10/GFGZF7"].map((doi) => csl(`@article{a, doi={${doi}}}`).DOI), ["10/gfgzf7", "10/gfgzf7"], "of shortdoi.org");
    assert.equal(csl("@article{a, doi={10.1007/978-3-319-10590-1{\\_}53}}").DOI, "10.1007/978-3-319-10590-1_53", "Mendeley");
    assert.equal(csl("@article{a, url={https://doi.org/10.1007/978-3-319-10590-1{_}53}}").URL, "https://doi.org/10.1007/978-3-319-10590-1_53");
    assert.equal(csl("@article{a, doi={10.1002/(SICI)1097-0258(19980815/30)17:15/16&lt;1661::AID-SIM968&gt;3.0.CO;2-2}}").DOI, "10.1002/(sici)1097-0258(19980815/30)17:15/16<1661::aid-sim968>3.0.co;2-2");
    assert.deepEqual(csl("@article{a, date={2019-05-12}}").issued, { "date-parts": [[2019, 5, 12]] });
    assert.deepEqual(csl("@article{a, year={(1999, in press)}}").issued, { "date-parts": [[1999]] });
    assert.equal(csl("@article{a, year={in press}}").issued, undefined);
  });

  test("types", () => {
    const type = (text: string) => csl(text).type;
    assert.deepEqual(["@book{a,}", "@incollection{a,}", "@phdthesis{a,}", "@techreport{a,}", "@misc{a, url={https://x.org}}", "@misc{a,}", "@software{a,}", "@weird{a,}", "@article{a,journal={Nature}}"].map(type), ["book", "chapter", "thesis", "report", "webpage", "document", "software", "document", "article-journal"]);
  });
});
