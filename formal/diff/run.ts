// SPDX-License-Identifier: AGPL-3.0-only

// node formal/diff/run.ts [--cases 2000] [--seed 1] [--op ledger.read] [--save cases.jsonl] [--search]
//
// With `--search` it stops at the first mismatch, and `--cases` says how far to look.
// Exit code 1 if kernel and model differ in a way that `known.ts` does not explain, or if a kind of outcome never occurred.

import { appendFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { type Mismatch, compare, search } from "./harness.ts";
import { KNOWN } from "./known.ts";
import { operations } from "./operations.ts";

const { values } = parseArgs({ options: { cases: { type: "string", default: "2000" }, seed: { type: "string", default: "1" }, op: { type: "string" }, save: { type: "string" }, search: { type: "boolean", default: false } } });
const chosen = values.op === undefined ? operations : operations.filter(({ name }) => name === values.op);
if (chosen.length === 0) throw new Error(`no operation ${values.op}; there are ${operations.map(({ name }) => name).join(", ")}`);
if (values.save !== undefined) writeFileSync(values.save, "");

let failed = false;
for (const op of chosen) {
  const { cases, seen, missing, mismatches, known } = (values.search ? search : compare)(op, { cases: Number(values.cases), seed: Number(values.seed) });
  const ok = mismatches.length === 0 && missing.length === 0;
  failed ||= !ok;
  console.log(`${ok ? "ok  " : "FAIL"} ${op.name}: ${cases} cases, ${mismatches.length} mismatches; ${Object.entries(seen).map(([kind, count]) => `${count} ${kind}`).join(", ")}`);
  for (const { name } of KNOWN.filter(({ ops }) => ops.includes(op.name))) {
    const { [name]: found = [] } = known;
    console.log(found.length > 0 ? `     known: ${name}, ${found.length} cases, for example ${found[0]!.case.id}` : `     known, but it did not occur: ${name}. If the kernel was mended, remove the entry from known.ts.`);
    save(found);
  }
  if (missing.length > 0) console.log(`     never happened: ${missing.join(", ")}`);
  for (const { case: item, kernel, model } of mismatches.slice(0, 5)) console.log(`     ${item.id}\n       in     ${short(item.in)}\n       kernel ${short(kernel)}\n       model  ${short(model)}`);
  save(mismatches);
}
process.exitCode = failed ? 1 : 0;

function save(all: readonly Mismatch[]): void {
  if (values.save !== undefined) for (const mismatch of all) appendFileSync(values.save, `${JSON.stringify(mismatch)}\n`);
}

function short(value: unknown): string {
  const text = JSON.stringify(value) ?? "undefined";
  return text.length > 600 ? `${text.slice(0, 600)}… (${text.length} characters)` : text;
}
