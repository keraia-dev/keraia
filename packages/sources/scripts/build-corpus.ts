// SPDX-License-Identifier: AGPL-3.0-only

// Derives the corrupted entries from the genuine ones and pins every case by hash.
// Usage: node packages/sources/scripts/build-corpus.ts

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashJson } from "@keraia/kernel/core";
import { type BibEntry, parseBibtex } from "../src/index.ts";

const DIR = join(import.meta.dirname, "../test/corpus");

export interface Case {
  id: string;
  /** Whether a careful librarian would accept the entry. */
  truth: "valid" | "invalid";
  /** What makes the case what it is: the kind of a genuine work, or of a corruption. */
  group: string;
  /** The genuine entry a corrupted one was made from. */
  pair?: string;
  bib: string;
  sha256: string;
}

const read = (name: string): BibEntry[] => {
  const { entries, problems } = parseBibtex(readFileSync(join(DIR, `${name}.bib`), "utf8"));
  if (problems.length > 0) throw new Error(`${name}.bib: ${JSON.stringify(problems)}`);
  return entries;
};
const print = ({ type, key, fields }: BibEntry): string => `@${type}{${key},\n${[...fields].filter(([name]) => name !== "group").map(([name, value]) => `  ${name} = {${value}},\n`).join("")}}`;

const genuine = read("genuine");
const base = (key: string): BibEntry => genuine.find((entry) => entry.key === key) ?? (() => { throw new Error(`no entry ${key}`); })();
const field = (key: string, name: string): string => base(key).fields.get(name) ?? (() => { throw new Error(`${key} has no ${name}`); })();

type Change = Record<string, string | undefined>;
/** Group → base entry → fields that change; `undefined` removes a field. */
const CORRUPTIONS: Record<string, Record<string, Change>> = {
  "wrong-doi": {
    "devlin-etal-2019-bert": { doi: "10.18653/v1/2020.emnlp-main.550", url: undefined }, chen2016xgboost: { doi: "10.1145/3292500.3330701" }, breiman2001random: { doi: "10.1007/BF00994018" },
    hochreiter1997long: { doi: "10.1162/neco.2006.18.7.1527" }, hastie2009elements: { doi: "10.1007/978-3-642-49888-6" }, hopfield1982neural: { doi: "10.1073/pnas.1611835114" },
  },
  "dead-doi": { "karpukhin-etal-2020-dense": { doi: "10.18653/v1/2020.emnlp-main.99550" }, breiman2001random: { doi: "10.1023/A:1010933404399" }, hochreiter1997long: { doi: "10.1162/neco.1997.9.8.17359" }, chen2016xgboost: { doi: "10.1145/2939672.29397850" } },
  "wrong-arxiv": { kingma2014adam: { journal: "arXiv preprint arXiv:1412.6572" }, dosovitskiy2020image: { eprint: "2010.11939" }, touvron2023llama: { howpublished: "\\url{https://arxiv.org/abs/2302.13917}" } },
  "swapped-authors": {
    he2016deep: { author: field("goodfellow2014generative", "author") }, pennington2014glove: { author: field("mikolov2013efficient", "author") }, ioffe2015batch: { author: field("loshchilov2017fixing", "author") },
    srivastava2014dropout: { author: field("lecun1998gradient", "author") }, kingma2014adam: { author: field("devlin2018bert", "author") }, breiman2001random: { author: field("vapnik1971uniform", "author") }, altschul1990basic: { author: field("hopfield1982neural", "author") },
  },
  "replaced-author": {
    vaswani2017attention: { author: field("vaswani2017attention", "author").replace("Parmar, Niki", "Le, Quoc V") }, he2016deep: { author: "He, Kaiming and Zhang, Xiangyu and Ren, Shaoqing and Girshick, Ross" },
    "karpukhin-etal-2020-dense": { author: field("karpukhin-etal-2020-dense", "author").replace("Chen, Danqi", "Zettlemoyer, Luke") },
  },
  "reordered-authors": { he2016deep: { author: "Zhang, Xiangyu and He, Kaiming and Ren, Shaoqing and Sun, Jian" }, "devlin-etal-2019-bert": { author: "Chang, Ming-Wei and Devlin, Jacob and Lee, Kenton and Toutanova, Kristina" } },
  // The first one is what Google Scholar really exports: it credits a reviewer of the book.
  "added-author": { bishop2006pattern: { author: "Bishop, Christopher M and Nasrabadi, Nasser M" }, hochreiter1997long: { author: `${field("hochreiter1997long", "author")} and Bengio, Yoshua` }, lecun1998gradient: { author: `${field("lecun1998gradient", "author")} and Hinton, Geoffrey` } },
  "wrong-year": { he2016deep: { year: "2012" }, vaswani2017attention: { year: "2014" }, hochreiter1997long: { year: "2001" }, "devlin-etal-2019-bert": { year: "2015" }, altschul1990basic: { year: "1985" }, kohn1965self: { year: "1971" }, srivastava2014dropout: { year: "2010" } },
  "changed-title": {
    he2016deep: { title: "Deep residual learning for speech recognition" }, pennington2014glove: { title: "Glove: Local vectors for word representation" }, ioffe2015batch: { title: "Batch normalization: Accelerating deep network training by reducing internal gradient shift" },
    "devlin-etal-2019-bert": { title: "{BERT}: Pre-training of Deep Bidirectional Transformers for Image Understanding" }, lecun1998gradient: { title: "Gradient-based learning applied to speech recognition" },
  },
  chimera: Object.fromEntries(([["srivastava2014dropout", "scikit-learn"], ["paszke2019pytorch", "brown2020language"], ["chen2016xgboost", "pennington2014glove"], ["hinton2015distilling", "mikolov2013efficient"], ["altschul1990basic", "hopfield1982neural"]] as const).map(([title, rest]): [string, Change] => {
    const other = Object.fromEntries(base(rest).fields) as Change;
    return [title, { ...Object.fromEntries([...base(title).fields.keys()].map((name): [string, undefined] => [name, undefined])), ...other, doi: undefined, volume: undefined, pages: undefined, title: field(title, "title") }];
  })),
};

function* cases(): Generator<Omit<Case, "sha256">> {
  for (const entry of genuine) yield { id: entry.key, truth: "valid", group: entry.fields.get("group")!, bib: print(entry) };
  // One year apart is what online-first and print dates differ by, so it is a note and not an error.
  for (const [key, year] of [["he2016deep", "2015"], ["breiman2001random", "2002"]] as const) yield { id: `year-off-by-one/${key}`, truth: "valid", group: "year-off-by-one", pair: key, bib: print(changed(base(key), { year })) };
  for (const [group, changes] of Object.entries(CORRUPTIONS)) for (const [key, change] of Object.entries(changes)) yield { id: `${group}/${key}`, truth: "invalid", group, pair: key, bib: print(changed(base(key), change)) };
  for (const entry of read("invented")) yield { id: `invented/${entry.key.slice(4)}`, truth: "invalid", group: "invented", bib: print(entry) };
  for (const entry of read("retracted")) yield { id: `retracted/${entry.key}`, truth: "invalid", group: "retracted", bib: print(entry) };
}

function changed(entry: BibEntry, change: Change): BibEntry {
  const fields = new Map(entry.fields);
  for (const [name, value] of Object.entries(change)) if (value === undefined) fields.delete(name); else fields.set(name, value);
  return { ...entry, fields };
}

const lines = [...cases()].map((one) => JSON.stringify({ ...one, sha256: hashJson(one) }));
writeFileSync(join(DIR, "cases.jsonl"), `${lines.join("\n")}\n`);
console.log(`${lines.length} cases`);
