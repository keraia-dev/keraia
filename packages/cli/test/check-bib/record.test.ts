// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { BlobStore, Ledger, sha256 } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import { Answers, type CslItem, deriveEntry, entryChecks, readAnswer } from "@keraia/kernel/registry";
import type { BibliographyEntry, EventType, LedgerEvent } from "@keraia/schema";
import { bibliographyRecord, readBibliography } from "@keraia/sources";
import { Desk, bib } from "./support.ts";

const MIXED = bib("he2016deep", "wrong-doi/devlin-etal-2019-bert", "hochreiter1991untersuchungen", "retracted/wakefield1998ileal", "devlin2018bert");
const ofType = <T extends EventType>(events: readonly LedgerEvent[], type: T) => events.filter((event) => event.type === type) as LedgerEvent<T>[];

async function kept(content: string, change: (desk: Desk) => void = () => {}) {
  const desk = new Desk(content);
  change(desk);
  const report = await desk.report("--ledger", "kept");
  const paths = projectPaths(join(desk.folder, "kept"));
  return { desk, report, events: Ledger.read(paths.ledger), blobs: new BlobStore(paths.blobs) };
}

describe("the ledger of a check", () => {
  test("alone repeats every result of the report, without a network", async () => {
    const { events, blobs, report } = await kept(MIXED);
    const [recorded] = ofType(events, "bibliography.recorded");
    const entries = blobs.getJson(recorded!.data.entries) as BibliographyEntry[];
    assert.deepEqual([recorded!.data.count, entries.map(({ key }) => key)], [5, report.entries.map(({ key }) => key)]);
    const checks = ofType(events, "check.recorded").map(({ data }) => data);
    assert.equal(checks.length, 15);
    for (const [index, { csl }] of entries.entries()) {
      const own = checks.filter(({ target }) => "entry" in target && target.entry === index && target.bibliography === recorded!.data.bibliography);
      const answers = own.flatMap(({ responses }) => responses ?? []).map((response) => readAnswer(response, response.fetch.outcome !== "undetermined" && response.fetch.body ? blobs.get(response.fetch.body) : undefined) ?? assert.fail(response.fetch.url));
      const status = deriveEntry(csl as CslItem, new Answers(answers));
      assert.deepEqual(entryChecks(status), own.map(({ check: _, target: __, ...draft }) => draft), report.entries[index]!.key);
      assert.equal(status.verdict, report.entries[index]!.verdict);
      assert.deepEqual(report.entries[index]!.checks, own.map(({ code, algorithm, verdict, ...rest }) => ({ code, algorithm, verdict, ...("reason" in rest && { reason: rest.reason }) })));
    }
  });

  test("is about the whole file, also where the paper cites only a part of it", async () => {
    const desk = new Desk(MIXED);
    desk.write("paper.tex", "\\cite{he2016deep,gone}\n\\bibliography{refs}");
    const { code } = await desk.call(["paper.tex", "--ledger", "kept"]);
    assert.equal(code, 1);
    const paths = projectPaths(join(desk.folder, "kept"));
    const [events, blobs] = [Ledger.read(paths.ledger), new BlobStore(paths.blobs)];
    // What a verifier does that has the file: read it again and compare (docs/bundle-format.md 11.1).
    const { facts, entries } = bibliographyRecord(readBibliography({ path: "paper.tex", content: desk.read("paper.tex") }, (name) => (name === "refs.bib" ? desk.read(name) : undefined)));
    const { bibliography: _, entries: blob, ...recorded } = ofType(events, "bibliography.recorded")[0]!.data;
    assert.deepEqual([recorded, blobs.getJson(blob)], [facts, JSON.parse(JSON.stringify(entries))]);
    const checks = ofType(events, "check.recorded").map(({ data }) => data);
    for (const [index, { csl }] of entries.entries()) {
      const own = checks.filter(({ target }) => "entry" in target && target.entry === index);
      assert.deepEqual(own.map(({ code: one }) => one), ["D-ID", "D-RETRACT", "D-VERSION"]);
      if (index === 0) continue;
      assert.ok(own.every(({ verdict, responses }) => verdict !== "fail" && responses!.length === 0), "nobody was asked about it");
      assert.deepEqual(entryChecks(deriveEntry(csl as CslItem, new Answers())), own.map(({ check: _check, target: __, ...draft }) => draft));
    }
  });

  test("names the file by hash and name, is of its own kind and ends with its counts", async () => {
    const { events } = await kept(MIXED);
    assert.deepEqual([events[0]!.type, events[0]!.data], ["project.initialized", { kind: "check-bib", name: "refs.bib", format: "keraia/ledger@1" }]);
    assert.equal(ofType(events, "bibliography.recorded")[0]!.data.file, sha256(MIXED));
    const last = events.at(-1)!;
    assert.ok(last.type === "session.ended" && last.data.reason === "completed" && last.data.counts.events === events.length - 1);
    const { pass, fail, inconclusive } = last.data.counts.checks;
    assert.equal(pass + fail + inconclusive, 15);
    const nested = new Desk();
    mkdirSync(join(nested.folder, "secret-project"));
    nested.write("secret-project/refs.bib", MIXED);
    await nested.call(["secret-project/refs.bib", "--ledger", "kept"]);
    assert.doesNotMatch(readFileSync(join(projectPaths(join(nested.folder, "kept")).ledger, "events.jsonl"), "utf8"), /secret-project|keraia-check-bib-test/, "no folder of this computer");
  });

  test("shows what could not be read, and the silence of registries", async () => {
    const { events } = await kept(`${bib("he2016deep")}\n@article{broken, title={never closed`, (desk) => { desk.answer = () => ({ status: 503, type: "text/html", body: "" }); });
    assert.deepEqual(ofType(events, "bibliography.recorded")[0]!.data.problems?.map(({ code }) => code), ["unclosed"]);
    const responses = ofType(events, "check.recorded").flatMap(({ data }) => data.responses ?? []);
    assert.ok(responses.length > 0 && responses.every(({ fetch: { outcome } }) => outcome === "undetermined"));
  });

  test("is written once: a folder that has one is refused before anybody is asked, and an interrupted check writes none", async () => {
    const { desk } = await kept(MIXED);
    const again = await desk.call(["refs.bib", "--ledger", "kept", "--max-age", "0"]);
    assert.deepEqual([again.code, again.requests], [4, []]);
    assert.match(again.err, /kept holds a ledger already/);
    const other = new Desk(MIXED);
    assert.equal((await other.call(["refs.bib", "--ledger", "kept"], 5)).code, "interrupted");
    assert.equal(existsSync(join(other.folder, "kept")), false);
  });
});
