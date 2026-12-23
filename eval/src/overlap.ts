// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { findArxivId, findDoi, fold, wordsOf } from "../../packages/kernel/src/registry/index.ts";
import { type ParsedEntry, readBibliography } from "../../packages/sources/src/index.ts";

/** What identifies the work of an entry well enough to find it in another set. */
export interface Signature { ids: string[]; words: ReadonlySet<string> }

const NEAR = 0.8;

export function signatureOf(bib: string): Signature {
  const { entries } = readBibliography({ path: "entry.bib", content: bib });
  if (entries.length !== 1) throw new Error(`one entry expected, found ${entries.length}: ${bib.slice(0, 80)}`);
  return signature(entries[0]!);
}

function signature({ csl }: ParsedEntry): Signature {
  const text = JSON.stringify(csl);
  const [doi, arxiv] = [findDoi(csl.DOI ?? ""), findArxivId(text)];
  return { ids: [doi && `doi:${doi.toLowerCase()}`, arxiv && `arxiv:${arxiv.id}`].filter((id) => id !== undefined), words: new Set(wordsOf(csl.title ?? "")) };
}

/** Same DOI, same arXiv ID, or titles that share at least four of five words. */
export function sameWork(a: Signature, b: Signature): string | undefined {
  const id = a.ids.find((one) => b.ids.includes(one));
  if (id) return id;
  const common = [...a.words].filter((word) => b.words.has(word)).length;
  const all = a.words.size + b.words.size - common;
  return all > 0 && common / all >= NEAR ? "title" : undefined;
}

/** Every entry that the rules of check-bib were tuned or measured on before this benchmark. */
export function developmentSet(corpus: string): { id: string; signature: Signature }[] {
  const files = readdirSync(corpus, { recursive: true, encoding: "utf8" }).sort();
  const cases = files.filter((path) => path.endsWith("cases.jsonl")).flatMap((path) => readFileSync(join(corpus, path), "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as { id: string; bib: string }));
  const plain = files.filter((path) => path.endsWith(".bib")).flatMap((path) => readBibliography({ path, content: readFileSync(join(corpus, path)) }).entries.map((entry) => ({ id: `${path}/${entry.key}`, signature: signature(entry) })));
  return [...cases.map(({ id, bib }) => ({ id, signature: signatureOf(bib) })), ...plain];
}

const CODE = ["sources/src", "sources/test", "sources/scripts", "kernel/src/registry", "kernel/test/registry", "kernel/test/support"];

/** The code of check-bib and its other tests as one text, to look up whether they know a reference. */
export function readCode(packages: string): string {
  const files = CODE.flatMap((folder) => readdirSync(join(packages, folder), { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".ts")).map((path) => join(packages, folder, path)));
  return files.sort().map((path) => fold(readFileSync(path, "utf8"))).join("\n");
}

/** Short titles are ordinary words and prove nothing. */
const TELLING_LENGTH = 20;

export function mentions(code: string, bib: string): boolean {
  const { csl } = readBibliography({ path: "entry.bib", content: bib }).entries[0]!;
  const title = fold(csl.title ?? "");
  return (title.length >= TELLING_LENGTH && code.includes(title)) || signature({ csl } as ParsedEntry).ids.some((id) => code.includes(id.slice(id.indexOf(":") + 1)));
}
