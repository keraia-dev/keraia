// SPDX-License-Identifier: AGPL-3.0-only

// Prints the results of recorded cases; `--pin` writes them to expected.json next to the cases.
// Usage: node packages/sources/scripts/evaluate.ts <cases.jsonl> <responses.jsonl> [--all] [--pin]

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { measure, readCases, runCases } from "../test/support/corpus.ts";
import { readRecorded } from "../test/support/replay.ts";

const [casesPath, responsesPath, ...flags] = process.argv.slice(2) as [string, string, ...string[]];
const all = flags.includes("--all");
const { outcomes, missing, requests } = await runCases(readCases(casesPath), readRecorded(responsesPath));
for (const { one, entry, result } of outcomes) {
  const expected = one.truth === "valid" ? "pass" : "fail";
  if (!all && entry.verdict === expected) continue;
  console.log(`${one.truth === "valid" ? "+" : "-"} ${one.id.padEnd(46)} ${result} [${entry.flags.join(" ")}]${entry.silent.length > 0 ? ` silent: ${entry.silent.join(" ")}` : ""}`);
  for (const { field, claimed, registered, registry, detail } of entry.differences) console.log(`      ${field}: ${claimed.slice(0, 90)} | ${registry}: ${registered.slice(0, 90)}${detail ? ` (${detail.slice(0, 120)})` : ""}`);
}
const groups = new Map<string, Record<string, number>>();
for (const { one, entry } of outcomes) {
  const row = groups.get(`${one.truth} ${one.group}`) ?? {};
  row[entry.verdict] = (row[entry.verdict] ?? 0) + 1;
  groups.set(`${one.truth} ${one.group}`, row);
}
console.table(Object.fromEntries([...groups].map(([group, row]) => [group, { pass: row["pass"] ?? 0, fail: row["fail"] ?? 0, inconclusive: row["inconclusive"] ?? 0 }])));
console.log(measure(outcomes), { requests, notRecorded: missing.length });
for (const question of missing.slice(0, 20)) console.log("not recorded:", JSON.stringify(question));
if (flags.includes("--pin")) writeFileSync(join(dirname(casesPath), "expected.json"), `${JSON.stringify(Object.fromEntries(outcomes.map(({ one, result }) => [one.id, result])), null, 1)}\n`);
