// SPDX-License-Identifier: AGPL-3.0-only

// Draws the sample from the published files and writes data/sample.jsonl, data/left-out.json and what the study
// of Badalova and Mayr published about the same references.
// The files are loaded into <folder> unless they are there; a wrong hash stops everything.
// Usage: node eval/scripts/prepare.ts <folder outside the repository>

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FILES, badalovaId, badalovaRows, checkHash, readBadalova, readHallmark, sha256 } from "../src/data.ts";
import { developmentSet, readCode } from "../src/overlap.ts";
import { drawSample, toJsonl } from "../src/sample.ts";

const [folder] = process.argv.slice(2);
if (folder === undefined) throw new Error("usage: prepare.ts <folder>");
mkdirSync(folder, { recursive: true });

async function load(name: keyof typeof FILES): Promise<string> {
  const path = join(folder!, name);
  if (!existsSync(path)) writeFileSync(path, new Uint8Array(await (await fetch(FILES[name].url, { headers: { "user-agent": "citation-benchmark/0.1" } })).arrayBuffer()));
  const content = readFileSync(path);
  checkHash(name, content);
  return content.toString("utf8");
}

const data = join(import.meta.dirname, "../data");
const table = await load("badalova");
const badalova = readBadalova(table, await load("transcription"));
const hallmark = readHallmark(await load("hallmark"));
const packages = join(import.meta.dirname, "../../packages");
const { sample, left } = drawSample(badalova, hallmark, developmentSet(join(packages, "sources/test/corpus")), readCode(packages));
writeFileSync(join(data, "sample.jsonl"), toJsonl(sample));
writeFileSync(join(data, "left-out.json"), `${JSON.stringify(left, null, 1)}\n`);
const isSampled = new Set(sample.map(({ id }) => id));
const STUDIED = ["checkifexist", "hallucitechecker", "hallucinator", "halref", "refchecker", "bibcheck"];
writeFileSync(join(data, "published-badalova-mayr.json"), `${JSON.stringify(Object.fromEntries(badalovaRows(table).filter((row) => isSampled.has(badalovaId(row))).map((row) => [badalovaId(row), Object.fromEntries(STUDIED.map((tool) => [tool, row[tool]]))])), null, 1)}\n`);

console.log(`${sample.length} references, sha256 ${sha256(toJsonl(sample))}`);
console.table(Object.fromEntries([...Map.groupBy(sample, ({ set, kind }) => `${set} ${kind}`)].sort().map(([name, items]) => [name, items.length])));
console.table(Object.fromEntries([...Map.groupBy(left, ({ set, because }) => `${set}: ${because.replace(/:.*?(\(|$)/, " $1")}`)].map(([name, items]) => [name, items.length])));
