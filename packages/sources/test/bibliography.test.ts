// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { jcs, sha256 } from "@keraia/kernel/core";
import { BibliographyEntry, EVENTS, assertValid } from "@keraia/schema";
import { bibliographyRecord, readBibliography } from "../src/index.ts";

describe("reading a bibliography", () => {
  test("a manuscript with its parts and bibliography files", () => {
    const files: Record<string, string> = {
      "refs": "", "refs.bib": "@article{a, title={One}}\n@article{b, title={Two}}", "intro.tex": "As \\cite{a,c} say.",
    };
    const tex = "\\input{intro}\\cite{b}\n\\bibliography{refs}\n\\bibliography{gone}";
    const read = readBibliography({ path: "paper.tex", content: tex }, (path) => files[path] || undefined);
    assert.deepEqual([read.format, read.sha256, read.entries.map(({ key, file, line }) => [key, file, line])], ["tex", sha256(tex), [["a", "refs.bib", 1], ["b", "refs.bib", 2]]]);
    assert.deepEqual(read.citations?.map(({ key, file }) => [key, file]), [["b", "paper.tex"], ["a", "intro.tex"], ["c", "intro.tex"]]);
    assert.deepEqual(read.problems.map(({ code, detail }) => [code, detail]), [["missing_file", "gone.bib"]]);
  });

  test("whatever is put in with \\input is LaTeX, and what comes with LaTeX is not missing", () => {
    const files: Record<string, string> = { "intro.txt": "As \\cite{a} say.", "refs.bib": "@article{a, title={One}}" };
    const { citations, entries, problems } = readBibliography({ path: "paper.tex", content: "\\input{intro.txt}\\bibliography{IEEEabrv,refs}" }, (path) => files[path]);
    assert.deepEqual([citations!.map(({ key }) => key), entries.map(({ key }) => key), problems], [["a"], ["a"], []]);
  });

  test("files that name each other end", () => {
    const read = readBibliography({ path: "a.tex", content: "\\input{b}\\cite{x}" }, (path) => (path === "b.tex" ? "\\input{a.tex}\\input{b}\\cite{y}" : undefined));
    assert.deepEqual(read.citations?.map(({ key }) => key), ["x", "y"]);
  });

  test("CSL-JSON as a list, as an export of Zotero, and broken", () => {
    assert.deepEqual(readBibliography({ path: "a.json", content: '[{"id":"x","type":"book","title":"T"}, 7]' }).entries.map(({ key, csl }) => [key, csl.title]), [["x", "T"]]);
    assert.deepEqual(readBibliography({ path: "a.json", content: '[{"id":"x","type":"book"}, 7]' }).problems.map(({ code }) => code), ["invalid_item"]);
    assert.deepEqual(readBibliography({ path: "a.json", content: '{"items":[{"citation-key":"k","id":1,"type":"book"}]}' }).entries.map(({ key }) => key), ["k"]);
    assert.deepEqual(readBibliography({ path: "a.json", content: "{" }).problems.map(({ code }) => code), ["invalid_json"]);
  });

  test("a file in Latin-1 is not garbled", () => {
    const [entry] = readBibliography({ path: "old.bib", content: Buffer.from("@book{x, author={M\xfcller, J.}}", "latin1") }).entries;
    assert.deepEqual(entry!.csl.author, [{ family: "Müller", given: "J." }]);
  });

  test("the other encodings of old files are read, or the text is left out and that is said", () => {
    const text = "@article{k, author={Иванов, Иван}, title={О распределении простых чисел в прогрессиях}, year={1965}, doi={10.1000/x}}";
    const windows1251 = Uint8Array.from([...text].map((char) => { const code = char.charCodeAt(0); return code < 128 ? code : code - 0x350; }));
    const read = (content: Uint8Array) => readBibliography({ path: "old.bib", content });
    assert.deepEqual([read(windows1251).entries[0]!.csl.title, read(windows1251).problems], ["О распределении простых чисел в прогрессиях", []]);
    const header = new TextEncoder().encode("% Encoding: GBK\n");
    // "Principles of number theory" in GBK.
    const gbk = Uint8Array.from([...new TextEncoder().encode("@book{k, title={"), 0xca, 0xfd, 0xc2, 0xdb, 0xd4, 0xad, 0xc0, 0xed, ...new TextEncoder().encode("}, year={1998}}")]);
    assert.equal(read(Uint8Array.from([...header, ...gbk])).entries[0]!.csl.title, "数论原理");
    const { entries, problems } = read(gbk);
    assert.deepEqual([entries[0]!.csl.title, entries[0]!.csl.issued, problems.map(({ code }) => code)], [undefined, { "date-parts": [[1998]] }, ["encoding"]], "garbled words would be looked up and never found");
    for (const [label, bom] of [["utf-16le", [0xff, 0xfe]], ["utf-16be", [0xfe, 0xff]]] as const) {
      const wide = Uint8Array.from([...bom, ...[..."@book{k, title={Naïve}}"].flatMap((char) => (label === "utf-16le" ? [char.charCodeAt(0), 0] : [0, char.charCodeAt(0)]))]);
      assert.equal(read(wide).entries[0]?.csl.title, "Naïve", label);
    }
  });

  test("a file without a single readable entry is a problem, not an empty bibliography", () => {
    for (const [path, content] of [["a.bib", ""], ["a.bib", "<!DOCTYPE html><html>Sign in</html>"], ["a.bib", "TY  - JOUR\nTI  - A Title\nER  -"], ["a.json", "[]"], ["a.tex", "\\cite{x} and no list"], ["a.bbl", "\\refsection{0}"]] as const) {
      assert.deepEqual(readBibliography({ path, content }).problems.map(({ code }) => code), ["no_entries"], `${path}: ${content.slice(0, 20)}`);
    }
    assert.deepEqual(readBibliography({ path: "a.tex", content: "A text that cites nothing." }).problems, []);
  });

  test("the reference list that LaTeX made is read, on its own and in the place of a missing .bib", () => {
    const list = "\\begin{thebibliography}{9}\\bibitem{a} J.~Doe. \\newblock A title of a paper. \\newblock Nature, 2001.\\end{thebibliography}";
    assert.deepEqual(readBibliography({ path: "paper.bbl", content: list }).entries.map(({ key, csl }) => [key, csl.title]), [["a", "A title of a paper"]]);
    const read = (files: Record<string, string>) => { const { entries, problems } = readBibliography({ path: "paper.tex", content: "\\cite{a}\\bibliography{refs}" }, (path) => files[path]); return [entries.map(({ key, file }) => [key, file]), problems.map(({ detail }) => detail)]; };
    assert.deepEqual(read({ "paper.bbl": list }), [[["a", "paper.bbl"]], []]);
    assert.deepEqual(read({ "paper.bbl": list, "refs.bib": "@misc{a, title={T}}" }), [[["a", "refs.bib"]], []]);
    assert.deepEqual(read({}), [[], ["refs.bib"]]);
    // Of two .bib files one is missing: the list has the entries of both, and nothing is there twice.
    const both = list.replace("\\end{", "\\bibitem{b} R.~Roe. \\newblock Another title of a paper. \\newblock Nature, 2002.\\end{");
    const { entries, problems } = readBibliography({ path: "paper.tex", content: "\\cite{a,b}\\bibliography{refs,more}" }, (path) => ({ "paper.bbl": both, "refs.bib": "@misc{a, title={T}}" })[path]);
    assert.deepEqual([entries.map(({ key, file }) => [key, file]), problems], [[["a", "refs.bib"], ["b", "paper.bbl"]], []]);
    assert.deepEqual(readBibliography({ path: "paper.tex", content: "\\cite{a} % the list is put in by the publisher" }, (path) => (path === "paper.bbl" ? list : undefined)).entries.length, 1);
    assert.deepEqual(readBibliography({ path: "paper.tex", content: "\\input{paper.bbl}" }, () => list).entries.length, 1);
  });

  test("macros and crossrefs hold from one .bib file to the next", () => {
    const files: Record<string, string> = { "abbr.bib": "@string{jml = {Journal of Machine Learning Research}}", "refs.bib": "@article{a, title={T}, journal=jml}\n@inproceedings{p, title={P}, crossref={vol}}", "vol.bib": "@proceedings{vol, title={The Meeting}, year={2010}}" };
    const { entries, problems } = readBibliography({ path: "a.tex", content: "\\cite{a}\\bibliography{abbr,refs,vol}" }, (path) => files[path]);
    assert.deepEqual([entries.map(({ key, csl }) => [key, csl["container-title"]]), problems], [[["a", "Journal of Machine Learning Research"], ["p", "The Meeting"], ["vol", undefined]], []]);
  });

  test("the record names what was dropped, and is valid", () => {
    const { facts, entries } = bibliographyRecord(readBibliography({ path: "a.bib", content: "@article{a, title={One}}\n@article{b, title}\n@article{c, title={Three}}" }));
    assert.deepEqual([facts.count, facts.problems?.length], [entries.length, 1]);
    assertValid(EVENTS["bibliography.recorded"], { bibliography: "01JE0000000000000000000001", entries: { sha256: sha256(jcs(entries)), class: "public" }, ...facts }, "event");
    for (const entry of entries) assertValid(BibliographyEntry, entry, entry.key);
    for (const content of ["", Uint8Array.from([..."@misc{a, title={"].map((char) => char.charCodeAt(0)).concat(0xca, 0xfd, 0xc2, 0xdb, 0xd4, 0xad, 0x7d, 0x7d))]) {
      const { facts } = bibliographyRecord(readBibliography({ path: "a.bib", content }));
      assertValid(EVENTS["bibliography.recorded"], { bibliography: "01JE0000000000000000000001", entries: { sha256: sha256(""), class: "public" }, ...facts }, facts.problems![0]!.code);
    }
  });
});
