// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CheckBibReport, assertValid, check } from "@keraia/schema";
import { annotationsOf, markdownOf, outputsOf } from "../../src/check-bib/github.ts";
import { sarifOf } from "../../src/check-bib/sarif.ts";
import { printText } from "../../src/check-bib/text.ts";
import { Desk, bib, knowsNothing } from "./support.ts";

interface Sarif { version: string; runs: { tool: { driver: { rules: { id: string }[] } }; results: { ruleId: string; ruleIndex: number; level: string; message: { text: string }; locations: { physicalLocation: { artifactLocation: { uri: string }; region: { startLine: number } } }[]; partialFingerprints: Record<string, string> }[] }[] }

const MIXED = bib("he2016deep", "wrong-year/devlin-etal-2019-bert", "hochreiter1991untersuchungen", "retracted/wakefield1998ileal", "devlin2018bert");
const sarifIn = (desk: Desk): Sarif => JSON.parse(desk.read("out.sarif")) as Sarif;

describe("JSON", () => {
  test("follows its published schema, and the summary agrees with the entries", async () => {
    const { code, requests, ...report } = await new Desk(MIXED).report();
    assert.deepEqual([code, report.format, report.verdict, report.repeat, report.counts], [1, "keraia/check-bib@1", "fail", false, { total: 5, pass: 2, fail: 2, inconclusive: 1 }]);
    const [year] = report.entries.filter(({ reasons }) => reasons.includes("year_mismatch"));
    assert.deepEqual([year!.key, year!.verdict, year!.file, year!.resolved, year!.corrections.find(({ field }) => field === "year")?.value], ["devlin-etal-2019-bert", "fail", "refs.bib", undefined, "2019"]);
    assert.ok(year!.line! > 1);
    assert.equal(check(CheckBibReport, { ...report, extra: 1 }).ok, false);
  });

  test("is the only thing on standard output", async () => {
    const { out } = await new Desk(MIXED).call(["refs.bib", "--json"]);
    assert.deepEqual([out[0], out.at(-1)], ["{", "\n"]);
  });
});

describe("SARIF", () => {
  test("has one result for each reference that needs a person, at its line, and none for mere suggestions", async () => {
    const desk = new Desk(MIXED);
    const { entries } = await desk.report("--sarif", "out.sarif");
    const { version, runs: [run] } = sarifIn(desk);
    assert.equal(version, "2.1.0");
    const place = (key: string) => entries.find((entry) => entry.key === key)!.line;
    assert.deepEqual(run!.results.map(({ ruleId, level, locations: [at] }) => [ruleId, level, at!.physicalLocation.artifactLocation.uri, at!.physicalLocation.region.startLine]).sort(), [
      ["no_independent_record", "warning", "refs.bib", place("hochreiter1991untersuchungen")],
      ["retracted", "error", "refs.bib", place("wakefield1998ileal")],
      ["year_mismatch", "error", "refs.bib", place("devlin-etal-2019-bert")],
    ]);
    for (const { ruleId, ruleIndex } of run!.results) assert.equal(run!.tool.driver.rules[ruleIndex]!.id, ruleId);
    assert.match(run!.results.find(({ ruleId }) => ruleId === "year_mismatch")!.message.text, /^devlin-etal-2019-bert: The year is not the one that is registered\.\n[^]*\nSuggested: set year = \{2019\}/);
  });

  test("keeps the identity of a finding when lines are added above it", async () => {
    const desk = new Desk(MIXED);
    const prints = async () => { await desk.call(["refs.bib", "--sarif", "out.sarif"]); return sarifIn(desk).runs[0]!.results.map(({ partialFingerprints }) => partialFingerprints["keraiaReference/v1"]); };
    const before = await prints();
    desk.write("refs.bib", `% a comment\n\n${MIXED}`);
    assert.deepEqual(await prints(), before);
    assert.equal(new Set(before).size, 3);
  });

  test("a file without findings gives an empty list, which closes earlier alerts", async () => {
    const desk = new Desk(bib("he2016deep"));
    await desk.call(["refs.bib", "--sarif", "out.sarif"]);
    assert.deepEqual(sarifIn(desk).runs[0]!.results, []);
  });
});

describe("GitHub", () => {
  test("annotations at the lines, a table for the summary, and outputs for later steps", async () => {
    const desk = new Desk(MIXED);
    desk.variables = { GITHUB_STEP_SUMMARY: `${desk.folder}/summary.md`, GITHUB_OUTPUT: `${desk.folder}/outputs` };
    desk.write("outputs", "earlier=1\n");
    const { code, out } = await desk.call(["refs.bib", "--github"]);
    assert.equal(code, 1);
    assert.deepEqual(out.split("\n").filter((line) => line.startsWith("::")).map((line) => /^::(\w+) file=refs\.bib,line=\d+,title=([^:]+)::/.exec(line)?.slice(1)), [
      ["warning", "Reference%3A no independent record"], ["error", "Reference%3A year mismatch"], ["error", "Reference%3A retracted"],
    ]);
    assert.match(out, /^FAIL  refs\.bib/m, "the log has the text, too");
    assert.match(desk.read("summary.md"), /^### References in refs\.bib: fail\n\n2 wrong, 1 undecided, 2 confirmed of 5 references\.\n\n\| Result \| Reference \| Why \| Suggested \|\n\|---\|---\|---\|---\|\n\| fail \| /);
    assert.equal(desk.read("outputs"), "earlier=1\nverdict=fail\nrepeat=false\ntotal=5\npass=2\nfail=2\ninconclusive=1\n");
  });
});

describe("text from a hostile file or registry", () => {
  const HOSTILE = "::error::x\r\n::add-mask::a \u001b[2J\u001b]0;owned\u0007 \u009b31m ##[error]x \u202egnp.exe\u2028 | <img src=x onerror=alert(1)> [a](javascript:x) @everyone `x` %0A::error::y https://example.org";

  /** A report in which every free text is hostile, as far as its schema allows. */
  async function poisoned(): Promise<CheckBibReport> {
    const { code, requests, ...report } = await new Desk(MIXED).report();
    const spoil = (value: unknown, name = ""): unknown => Array.isArray(value) ? value.map((one) => spoil(one, name))
      : typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, spoil(one, key)]))
        : ["key", "title", "claimed", "registered", "detail", "value", "date", "doi", "record", "authors", "venue", "file", "path"].includes(name) || (name === "type" && typeof value === "string") ? HOSTILE : value;
    const spoilt: unknown = { ...(spoil(report) as object), undefinedKeys: [{ key: HOSTILE, file: HOSTILE, line: 3 }], uncitedKeys: [HOSTILE], unread: [{ code: "undefined_macro", detail: HOSTILE, file: HOSTILE, line: 1 }, { code: "malformed", detail: HOSTILE, file: HOSTILE, line: 2 }] };
    assertValid(CheckBibReport, spoilt, "report");
    return spoilt;
  }

  test("steers no terminal, gives GitHub no command, and is no markup", async () => {
    const report = await poisoned();
    const text = printText(report, false);
    assert.ok(text.includes("add-mask"), "the hostile text is in it");
    assert.doesNotMatch(text, /(?!\n)[\p{Cc}\p{Zl}\u202a-\u202e\u2066-\u2069]|##\[|31m|2J|owned/u);
    assert.deepEqual(text.split("\n").filter((line) => /^\s*::/.test(line)), []);

    const annotations = annotationsOf(report);
    assert.equal(annotations.length, 3 + 1 + 1);
    for (const line of annotations) assert.match(line, /^::(?:error|warning|notice) file=[^\p{Cc}:,]+,line=\d+,title=Reference%3A [\w ]+::[^\p{Cc}\p{Zl}\u202a-\u202e]+$/u);

    const summary = markdownOf(report);
    assert.doesNotMatch(summary.replaceAll("<br>", ""), /[<>@]|(?<!\\)[[\]`]|:\/\//);
    const rows = summary.split("\n").filter((line) => line.startsWith("|"));
    assert.ok(rows.length >= 6 && rows.every((line) => (line.match(/(?<!\\)\|/g) ?? []).length === 5));
    assert.doesNotMatch(outputsOf(report), /::/);
    assert.doesNotMatch(JSON.stringify((sarifOf(report) as Sarif).runs[0]!.results.map(({ message }) => message.text.replaceAll("\n", " "))), /\\u00|\\r|\u202e/);
  });

  test("the program itself lets none of it through", async () => {
    const desk = new Desk(`@article{::error::x, title={${HOSTILE}}, author={Qwfpg, ##[add-path]Zxcvb}, year={2019}, journal={${HOSTILE}}, doi={10.5555/none}}\n@article{::error::three, title={${HOSTILE}`);
    desk.answer = (url) => (url.includes("doi.org") ? { status: 404, type: "text/html", body: "<html>" } : url.includes("/works/doi:") ? { status: 404, body: JSON.stringify({ error: "Not Found" }) } : knowsNothing(url));
    const { out, err } = await desk.call(["refs.bib", "--github"]);
    assert.doesNotMatch(out + err, /(?!\n)[\p{Cc}\u202a-\u202e\u2066-\u2069]|##\[/u);
    for (const line of out.split("\n").filter((one) => /^\s*::/.test(one))) assert.match(line, /^::(error|warning|notice) file=refs\.bib,line=\d+,title=Reference%3A [\w ]+::/);
  });
});
