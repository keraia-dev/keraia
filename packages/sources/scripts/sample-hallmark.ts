// SPDX-License-Identifier: AGPL-3.0-only

// Takes a fixed sample of the HALLMARK benchmark (MIT, github.com/rpatrik96/hallmark, commit
// 848b453, data/v1.2/test_public.jsonl) in the form of our cases. The sample follows from the hashes
// of the keys, so nobody chose the entries.
// Usage: node packages/sources/scripts/sample-hallmark.ts <test_public.jsonl> <cases.jsonl> <skip> <count>

import { readFileSync, writeFileSync } from "node:fs";
import { hashJson, sha256 } from "@keraia/kernel/core";

interface Entry { bibtex_key: string; bibtex_type: string; fields: Record<string, string>; label: "VALID" | "HALLUCINATED"; hallucination_type: string | null }

const [from, to, skip, count] = process.argv.slice(2) as [string, string, string, string];
const entries = readFileSync(from, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Entry);
const chosen = entries.map((entry) => ({ entry, rank: sha256(`keraia held-out ${entry.bibtex_key}`) })).sort((a, b) => (a.rank < b.rank ? -1 : 1)).slice(Number(skip), Number(skip) + Number(count));
const lines = chosen.map(({ entry }) => {
  const bib = `@${entry.bibtex_type}{${entry.bibtex_key},\n${Object.entries(entry.fields).map(([name, value]) => `  ${name} = {${value}},\n`).join("")}}`;
  const one = { id: entry.bibtex_key, truth: entry.label === "VALID" ? "valid" : "invalid", group: entry.hallucination_type ?? "valid", bib };
  return JSON.stringify({ ...one, sha256: hashJson(one) });
});
writeFileSync(to, `${lines.join("\n")}\n`);
console.log(`${lines.length} of ${entries.length} entries`);
