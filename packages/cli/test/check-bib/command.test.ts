// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { USAGE } from "../../src/check-bib/arguments.ts";
import { CASES, Desk, bib, without } from "./support.ts";

const codeOf = async (content: string, ...args: string[]) => (await new Desk(content).call(["refs.bib", ...args])).code;

describe("exit codes", () => {
  test("0: every reference passed; 1: one is wrong; 2: one stays undecided although everybody answered", async () => {
    assert.equal(await codeOf(bib("he2016deep", "vaswani2017attention")), 0);
    assert.equal(await codeOf(bib("he2016deep", "wrong-year/devlin-etal-2019-bert", "hochreiter1991untersuchungen")), 1);
    assert.equal(await codeOf(bib("he2016deep", "hochreiter1991untersuchungen")), 2);
    assert.equal(await codeOf(bib("retracted/wakefield1998ileal")), 1);
  });

  test("3: registries were silent, so calling again may help", async () => {
    const desk = new Desk(bib("he2016deep"));
    desk.answer = () => ({ status: 503, type: "text/html", body: "<html>" });
    const { code, out } = await desk.call(["refs.bib"]);
    assert.equal(code, 3);
    assert.match(out, /did not answer\. This says nothing about the reference\./);
    assert.match(out, /Run the command again later: it asks only for what is missing\./);
  });

  test("--fail-on moves the line between errors and notes, and never hides that nothing was checked", async () => {
    const [wrong, unsure] = [bib("wrong-year/devlin-etal-2019-bert"), bib("hochreiter1991untersuchungen")];
    assert.deepEqual([await codeOf(wrong, "--fail-on", "fail"), await codeOf(unsure, "--fail-on", "fail")], [1, 0]);
    assert.deepEqual([await codeOf(wrong, "--fail-on", "inconclusive"), await codeOf(unsure, "--fail-on", "inconclusive")], [1, 2]);
    assert.deepEqual([await codeOf(wrong, "--fail-on", "never"), await codeOf(unsure, "--fail-on", "never")], [0, 0]);
    assert.equal((await new Desk().call(["missing.bib", "--fail-on", "never"])).code, 4);
  });

  test("4: the check did not take place, and nobody was asked", async () => {
    const desk = new Desk(bib("he2016deep"));
    for (const args of [[], ["refs.bib", "other.bib"], ["refs.pdf"], ["missing.bib"], ["."], ["refs.bib", "--fail-on", "warning"], ["refs.bib", "--max-age", "-1"], ["refs.bib", "--unknown"], ["refs.bib", "--json", "--github"], ["refs.bib", "--sarif", "no/such/folder.sarif"], ["refs.bib", "--sarif", "refs.bib"], ["refs.bib", "--bundle", "./refs.bib"]]) {
      const { code, out, err, requests } = await desk.call(args);
      assert.deepEqual([code, out, requests.length], [4, "", 0], args.join(" "));
      assert.match(err, /^keraia-kernel check-bib: .+/, args.join(" "));
    }
    assert.equal(desk.read("refs.bib"), bib("he2016deep"), "the bibliography is as it was");
  });

  test("the help names every option and every exit code", async () => {
    const { code, out } = await new Desk().call(["--help"]);
    assert.deepEqual([code, out], [0, USAGE]);
    for (const word of ["--bundle", "--json", "--sarif", "--github", "--fail-on", "--offline", "--max-age", "--cache", "--ledger", "KERAIA_CONTACT_EMAIL", "OPENALEX_API_KEY"]) assert.ok(USAGE.includes(word), word);
    for (const exit of ["0", "1", "2", "3", "4"]) assert.match(USAGE, new RegExp(`^(?:exit codes:| {12}) +${exit}  \\S`, "m"));
  });
});

describe("what a person reads", () => {
  test("each result with its place, its reason and the correction, and the verdict in the last lines", async () => {
    const { out } = await new Desk(bib("he2016deep", "wrong-doi/devlin-etal-2019-bert", "replaced-author/karpukhin-etal-2020-dense", "wrong-year/devlin-etal-2019-bert", "retracted/wakefield1998ileal", "hochreiter1991untersuchungen")).call(["refs.bib"]);
    assert.match(out, /^fail          devlin-etal-2019-bert  refs\.bib:\d+\n  Its identifier belongs to another work\.\n  10\.18653\/v1\/2020\.emnlp-main\.550 is registered for "Dense Passage Retrieval for Open-Domain Question Answering" \(\w+\)\n  -> set doi = \{10\.18653\/v1\/n19-1423\}$/m);
    assert.match(out, /A work with this title is registered, but with other authors\.\n  authors: not registered: Luke Zettlemoyer; left out: Danqi Chen \(\w+\)\n  -> set author = \{Karpukhin, Vladimir and /);
    assert.match(out, /The year is not the one that is registered\.\n(?:  .*\n)*  year: "\d{4}" here, "2019" registered \(\w+\)\n(?:  .*\n)*  -> set year = \{2019\}/);
    assert.match(out, /The work was retracted\.\n(?:  .*\n)*  notice: retraction, 2010-02-06, doi:10\.1016\/s0140-6736\(10\)60175-4, Retraction Watch 4036/);
    assert.match(out, /^inconclusive  hochreiter1991untersuchungen .*\n  Too few registries know this work to confirm it\. This is common for books, theses and reports, and no sign of an error\./m);
    assert.match(out, /\nFAIL  refs\.bib: 4 wrong, 1 undecided, 1 confirmed of 6 references\nAnswers of the registries from 2026-12-23\.\n$/);
    assert.ok(out.indexOf("inconclusive  hochreiter") < out.indexOf("fail          devlin"), "the worst comes last, where a terminal shows it");
  });

  test("as long as a registry is silent, nobody says that too few know the work", async () => {
    const desk = new Desk(bib("hochreiter1991untersuchungen"));
    desk.answer = without("api.openalex.org");
    const { code, out } = await desk.call(["refs.bib"]);
    assert.equal(code, 3);
    assert.match(out, /\bopenalex\b.* did not answer\. This says nothing about the reference\./);
    assert.doesNotMatch(out, /Too few registries/);
  });

  test("a preprint that was published passes with the advice to cite the publication", async () => {
    const { code, out } = await new Desk(bib("devlin2018bert")).call(["refs.bib"]);
    assert.equal(code, 0);
    assert.match(out, /^note          .*\n(?:  .*\n)*  -> cite doi:10\.18653\/v1\/n19-1423 instead: the preprint was published there/m);
  });

  test("colours and a line that is rewritten only for a person who watches", async () => {
    const desk = new Desk(bib("he2016deep"));
    assert.doesNotMatch(Object.values(await desk.call(["refs.bib"])).join(), /[\u001b\r]/);
    desk.isTerminal = { out: true, err: true };
    const { out, err } = await desk.call(["refs.bib"]);
    assert.match(out, /\u001b\[1;32mPASS\u001b\[0m/);
    assert.match(err, /\r1 of 1 references looked up\n$/);
    desk.variables = { NO_COLOR: "1" };
    assert.doesNotMatch((await desk.call(["refs.bib"])).out, /\u001b/);
  });
});

describe("a .tex file", () => {
  const paper = (...lines: string[]) => ["\\documentclass{article}", ...lines, "\\bibliography{refs}"].join("\n");

  test("its bibliographies are read from its own folder, and a key that nobody defined is an error at its place", async () => {
    const desk = new Desk(bib("he2016deep", "vaswani2017attention"));
    desk.write("paper.tex", paper("\\cite{he2016deep}", "text \\cite{typo2016}"));
    const { code, out } = await desk.call(["paper.tex"]);
    assert.equal(code, 1);
    assert.match(out, /^fail          typo2016  paper\.tex:3\n  This key is cited, and no entry has it\.$/m);
    assert.match(out, /FAIL  paper\.tex: 1 confirmed of 1 reference; 1 cited key without an entry/);
  });

  test("only what the paper prints is looked up, and the rest is named", async () => {
    const desk = new Desk(bib("he2016deep", "wrong-year/devlin-etal-2019-bert"));
    desk.write("paper.tex", paper("\\cite{he2016deep}"));
    const { code, out, requests } = await desk.call(["paper.tex"]);
    assert.equal(code, 0);
    assert.match(out, /1 entry is not cited in the paper and was not checked: devlin-etal-2019-bert/);
    assert.ok(requests.every(({ url }) => !/BERT|n19-1423/i.test(decodeURIComponent(url))));
    desk.write("paper.tex", paper("\\cite{he2016deep}\\nocite{*}"));
    assert.equal((await desk.call(["paper.tex"])).code, 1, "\\nocite{*} prints all");
    for (const unseen of ["\\input{\\parts/intro}", "\\input intro", "\\import{parts/}{intro}"]) {
      desk.write("paper.tex", paper("\\cite{he2016deep}", unseen));
      assert.equal((await desk.call(["paper.tex"])).code, 1, `${unseen} may cite any entry`);
    }
    desk.write("paper.tex", paper("no citation at all"));
    assert.equal((await desk.call(["paper.tex"])).code, 1, "a paper that seems to cite nothing is not waved through");
    desk.write("list.tex", "\\begin{thebibliography}{9}\\bibitem{a} He, K., Zhang, X., Ren, S., Sun, J.: Deep residual learning for image recognition. CVPR (2016)\\end{thebibliography}");
    assert.match((await desk.call(["list.tex"])).out, /of 1 reference\n/, "a list in the paper is printed, cited or not");
  });

  test("a key is not called undefined as long as a part of the bibliography could not be read", async () => {
    const desk = new Desk(bib("he2016deep"));
    desk.write("paper.tex", ["\\cite{he2016deep,other}", "\\bibliography{refs,gone}"].join("\n"));
    const { code, out } = await desk.call(["paper.tex"]);
    assert.equal(code, 2);
    assert.match(out, /The file gone\.bib is named here and could not be read, so nothing in it was checked\./);
    assert.match(out, /inconclusive  other  paper\.tex:1\n  No entry with this key was found, but a part of the bibliography could not be read\./);
    assert.doesNotMatch(out, /^fail/m);
  });

  test("a file that never ends or is no file is not opened", async () => {
    const desk = new Desk();
    Bun.spawnSync(["mkfifo", join(desk.folder, "pipe.bib")]);
    desk.write("paper.tex", "\\cite{x}\\input{/dev/zero}\\bibliography{pipe}");
    const { code, out } = await desk.call(["paper.tex"]);
    assert.equal(code, 2);
    assert.match(out, /The file \/dev\/zero/);
    assert.match(out, /The file pipe\.bib/);
  });
});

describe("what could not be read", () => {
  test("an entry that is dropped keeps the file from passing", async () => {
    const { code, out } = await new Desk(`${bib("he2016deep")}\n@article{broken, title={never closed`).call(["refs.bib"]);
    assert.equal(code, 2);
    assert.match(out, /^inconclusive  refs\.bib:\d+\n  An entry is never closed/m);
    assert.match(out, /INCONCLUSIVE  refs\.bib: 1 confirmed of 1 reference; 1 problem with reading the file/);
  });

  test("an abbreviation that only a style defines is a note", async () => {
    const { code, out } = await new Desk(bib("he2016deep").replace(/\}\s*$/, ", note = jcp}")).call(["refs.bib"]);
    assert.equal(code, 0);
    assert.match(out, /The abbreviation jcp is not defined/);
  });

  test("a file without references does not pass", async () => {
    assert.equal(await codeOf("% nothing yet\n"), 2);
  });
});

test("the check leaves nothing behind except the answers", async () => {
  const desk = new Desk(bib("he2016deep"));
  const temporary = join(desk.folder, "temporary");
  mkdirSync(temporary);
  const before = process.env["TMPDIR"];
  process.env["TMPDIR"] = temporary;
  try {
    assert.equal((await desk.call(["refs.bib"])).code, 0);
    assert.deepEqual(readdirSync(temporary), []);
  } finally {
    if (before === undefined) delete process.env["TMPDIR"]; else process.env["TMPDIR"] = before;
  }
  assert.deepEqual(readdirSync(desk.folder).sort(), [".cache", "refs.bib", "temporary"]);
  assert.deepEqual(readdirSync(join(desk.folder, ".cache/keraia/check-bib")), ["answers"]);
  desk.variables = { XDG_CACHE_HOME: join(desk.folder, "elsewhere") };
  await desk.call(["refs.bib"]);
  assert.ok(existsSync(join(desk.folder, "elsewhere/keraia/check-bib/answers")));
});

test("the whole development set in one call", async () => {
  const { counts, entries, verdict } = await new Desk(CASES.map((one) => one.bib).join("\n")).report();
  assert.deepEqual([counts.total, verdict], [CASES.length, "fail"]);
  assert.deepEqual(entries.filter(({ verdict: one }, i) => one === "fail" && CASES[i]!.truth === "valid").map(({ key }) => key), []);
  assert.ok(counts.fail > 30 && counts.pass > 30, JSON.stringify(counts));
});
