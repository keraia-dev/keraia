// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { type Outcome, TOOLS, type Tool, checkBib, citegate, hallucinator, paperPreflight, refchecker } from "../src/tools.ts";

// Ten entries of the development set, checked by each tool on 2026-12-23. Only the fields that are read are kept.
const FIXTURES = join(import.meta.dirname, "fixtures");
const KEYS = ["he2016deep", "chen2016xgboost", "goodfellow2016deep", "vapnik1971uniform", "inv-routing", "devlin-etal-2019-bert", "vaswani2017attention", "he2016deep-2", "wakefield1998ileal", "he2016deep-3"];
const temporary = mkdtempSync(join(tmpdir(), "check-bib-eval-"));
after(() => rmSync(temporary, { recursive: true, force: true }));

const outcomes = (tool: Tool, folder = join(FIXTURES, tool.name)) => { const said = tool.read(folder); return KEYS.map((key) => said.get(key)?.outcome); };

/** The report of a tool after a change, as its adapter would find it. */
function changed(tool: Tool, change: (text: string) => string, file = "report.json"): string {
  const folder = join(temporary, `${tool.name}-${Math.random()}`);
  cpSync(join(FIXTURES, tool.name), folder, { recursive: true });
  const path = join(folder, file);
  const before = readFileSync(path, "utf8");
  const after = change(before);
  assert.notEqual(after, before, "the change must change something");
  writeFileSync(path, after);
  return folder;
}

describe("what the tools say is read as the protocol has it", () => {
  const expected: [Tool, (Outcome | undefined)[]][] = [
    [checkBib, ["fine", "fine", "fine", "fine", "wrong", "wrong", "wrong", "wrong", "fine", "wrong"]],
    [paperPreflight, ["fine", "fine", "fine", "fine", "wrong", "wrong", "wrong", "wrong", "fine", "wrong"]],
    [hallucinator, ["fine", "wrong", "undecided", "fine", "undecided", "wrong", "undecided", "undecided", "fine", "fine"]],
    [citegate, ["fine", "fine", "wrong", "wrong", "wrong", "wrong", "wrong", "wrong", "fine", "wrong"]],
    // It drops an entry that repeats a title, so nobody knows about the last one.
    [refchecker, ["remark", "wrong", "undecided", "fine", "undecided", "wrong", "fine", "wrong", "fine", undefined]],
  ];
  for (const [tool, list] of expected) test(tool.name, () => assert.deepEqual(outcomes(tool), list));

  test("a retracted work is news, and no tool gets credit or blame for it", () => {
    const at = KEYS.indexOf("wakefield1998ileal");
    for (const tool of [checkBib, paperPreflight, citegate]) {
      const { outcome, why } = tool.read(join(FIXTURES, tool.name)).get(KEYS[at]!)!;
      assert.equal(outcome, "fine");
      assert.match(why.join(" "), /retract|REF004/i, tool.name);
    }
    // Next to another reason it does not hide that reason.
    const both = changed(checkBib, (text) => text.replace(/"retracted"/, '"retracted", "year_mismatch"'));
    assert.equal(outcomes(checkBib, both)[at], "wrong");
  });

  test("a difference on a passed entry is a remark, an open question stays open", () => {
    const flagged = changed(checkBib, (text) => text.replace(/("key": "he2016deep",[\s\S]*?"flags": )\[\]/, '$1["venue_differs"]'));
    assert.equal(outcomes(checkBib, flagged)[0], "remark");
    const news = changed(checkBib, (text) => text.replace(/("key": "he2016deep",[\s\S]*?"flags": )\[\]/, '$1["published_version", "correction"]'));
    assert.equal(outcomes(checkBib, news)[0], "fine");
    const open = changed(checkBib, (text) => text.replace(/("key": "he2016deep",\s*"verdict": )"pass"/, '$1"inconclusive"'));
    assert.equal(outcomes(checkBib, open)[0], "undecided");
    const undetermined = changed(paperPreflight, (text) => text.replace(/("key": "he2016deep",\s*"verdict": )"verified"/, '$1"cannot_determine"'));
    assert.equal(outcomes(paperPreflight, undetermined)[0], "undecided");
    const hint = changed(paperPreflight, (text) => text.replace(/("rule": "REF011",\s*"severity": )"warning"/, '$1"info"'));
    assert.equal(outcomes(paperPreflight, hint)[KEYS.indexOf("vaswani2017attention")], "remark");
  });

  test("a word that the protocol does not know stops the reading", () => {
    assert.throws(() => outcomes(citegate, changed(citegate, (text) => text.replace('"verified"', '"plausible"'))), /unknown verdict plausible/);
    assert.throws(() => outcomes(hallucinator, changed(hallucinator, (text) => text.replaceAll('"effective_status": "verified"', '"effective_status": "ok"'))), /unknown verdict ok/);
    assert.throws(() => outcomes(checkBib, changed(checkBib, (text) => text.replace('"pass"', '"maybe"'))), /unknown verdict maybe/);
    assert.throws(() => outcomes(paperPreflight, changed(paperPreflight, (text) => text.replace('"verified"', '"sure"'))), /unknown verdict sure/);
  });

  test("results that are counted by number cannot slip to the neighbour", () => {
    assert.throws(() => outcomes(hallucinator, changed(hallucinator, (text) => text.replace(/"original_number": 5\b/, '"original_number": 6'))), /is not entry/);
    // Two entries with one title: each time that the tool names the title stands for one of them.
    const twice = changed(refchecker, (text) => `${text}[10/10] Deep residual learning for image recognition\n`, "stdout.txt");
    assert.deepEqual([outcomes(refchecker)[9], outcomes(refchecker, twice)[9]], [undefined, "fine"]);
  });
});

test("requests are read with their host and their end", () => {
  for (const tool of TOOLS) {
    const requests = tool.requests(join(FIXTURES, tool.name));
    assert.ok(requests.length >= 14, `${tool.name}: ${requests.length}`);
    for (const { at, host, status } of requests) assert.ok(at > 1.79e9 && host.length >= 3 && status !== "?", JSON.stringify({ at, host, status }));
  }
  assert.ok(!hallucinator.requests(join(FIXTURES, "hallucinator")).some(({ host }) => host === "Standards"), "its built-in list is no request");
});
