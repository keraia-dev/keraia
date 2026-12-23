// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { before, describe, test } from "node:test";
import { hashJson } from "@keraia/kernel/core";
import { OUTAGES, type Outcome, measure, readCases, runCases } from "./support/corpus.ts";
import { type Recorded, readRecorded } from "./support/replay.ts";

const DIR = join(import.meta.dirname, "corpus");
const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

for (const { name, dir, floor } of [
  // Rules were tuned on the first set. The samples are entries of a public benchmark, chosen by hash. One rule was
  // changed after the first sample (a preprint renamed for publication), so only the second one is unseen.
  { name: "development set", dir: DIR, floor: { recall: 0.9, inconclusive: 0.1 } },
  { name: "first sample of HALLMARK", dir: join(DIR, "hallmark-1"), floor: { recall: 0.6, inconclusive: 0.1 } },
  // Three invented works are open and not refuted, because a registry cut its list off: 7 of 60 instead of 4.
  { name: "second sample of HALLMARK", dir: join(DIR, "hallmark-2"), floor: { recall: 0.6, inconclusive: 0.12 } },
  // Entries from the bibliographies of five scientific programs. Rules were changed because of some of them.
  { name: "sample of other sciences", dir: join(DIR, "fields"), floor: { recall: 0.75, inconclusive: 0.15 } },
]) {
  describe(`check-bib on the ${name}`, () => {
    const cases = readCases(join(dir, "cases.jsonl"));
    const expected = JSON.parse(readFileSync(join(dir, "expected.json"), "utf8")) as Record<string, string>;
    let recorded: Map<string, Recorded>;
    let outcomes: Outcome[];
    before(async () => {
      recorded = readRecorded(join(dir, "responses.jsonl"));
      const run = await runCases(cases, recorded);
      outcomes = run.outcomes;
      assert.deepEqual(run.missing, [], "a question nobody recorded would be answered with silence");
    });

    test("every case is the one that was pinned", () => {
      for (const { sha256, ...one } of cases) assert.equal(hashJson(one), sha256, one.id);
      assert.deepEqual(Object.keys(expected).sort(), cases.map(({ id }) => id).sort());
    });

    test("no genuine entry is called wrong, and the results are as recorded", (t) => {
      const { precision, recall, inconclusive, falseAlarms, missed, unnoticed, cleared } = measure(outcomes);
      t.diagnostic(`${cases.length} entries: precision ${percent(precision)}, recall ${percent(recall)}, inconclusive ${percent(inconclusive)}, genuine entries passed ${percent(cleared)}, wrong entries passed ${missed}, without a flag ${unnoticed}`);
      assert.deepEqual(Object.fromEntries(outcomes.map(({ one, result }) => [one.id, result])), expected);
      assert.equal(falseAlarms, 0);
      assert.ok(recall >= floor.recall && inconclusive <= floor.inconclusive, `${percent(recall)}, ${percent(inconclusive)}`);
    });

    test("whichever registry is down, no genuine entry fails, and nothing passes that did not", async () => {
      for (const down of OUTAGES) {
        const run = await runCases(cases, recorded, down);
        const name = `without ${down.join(", ") || "any outage"}`;
        assert.deepEqual(run.missing, [], name);
        assert.deepEqual(run.outcomes.filter(({ one, entry }, i) => entry.verdict !== "inconclusive" && (one.truth === "valid" ? entry.verdict === "fail" : entry.verdict === "pass" && outcomes[i]!.entry.verdict !== "pass")).map(({ one, result }) => `${one.id} ${result}`), [], name);
      }
    });
  });
}
