// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from "node:crypto";

export type Truth = "genuine" | "wrong";
export type SetName = "badalova-mayr" | "hallmark";

/** One reference with the label of its data set. Tools see `bib` and nothing else. */
export interface Item {
  id: string;
  set: SetName;
  truth: Truth;
  /** The class the data set gives: a HALLMARK type, `problematic`, or `genuine`. */
  kind: string;
  bib: string;
}

export interface SourceFile { url: string; sha256: string; license: string; credit: string }

/** The exact files. A file with another hash is refused. */
export const FILES = {
  hallmark: {
    url: "https://raw.githubusercontent.com/rpatrik96/hallmark/848b453eb37c5cabeaa5ed73c2865e0f95af52c6/data/v1.2/test_public.jsonl",
    sha256: "40bbd388e362e68e2b72d092adaa5ac3cbe20c7d838abbde29dc0c4288ea79c8", license: "MIT", credit: "HALLMARK v1.2.5, test_public, github.com/rpatrik96/hallmark at 848b453",
  },
  badalova: {
    url: "https://zenodo.org/api/records/24762550/files/manual_reference_verification_dataset.csv/content",
    sha256: "27e9e9da5a729fb78484f8848dab8dc4a2b20d8ec0a953a44067e5ab57285da8", license: "CC-BY-4.0", credit: "Badalova and Mayr, Manual Reference Verification Dataset 1.3.0, doi:10.5281/zenodo.24762550",
  },
  /** The references of Badalova and Mayr as BibTeX, made by the authors of paper-preflight and not by us. */
  transcription: {
    url: "https://raw.githubusercontent.com/Fanglei-Liu/paper-preflight/9e151c71674b906f6970897db06f759953196fcb/evals/badalova_mayr.bib",
    sha256: "89bbc129aa9e7158743855cb0fb67f261635ce83d92263c01a837c2aa76e30af", license: "MIT", credit: "paper-preflight, evals/badalova_mayr.bib at 9e151c7",
  },
} as const satisfies Record<string, SourceFile>;

export const sha256 = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

export function checkHash(name: keyof typeof FILES, content: Uint8Array): void {
  const found = sha256(content);
  if (found !== FILES[name].sha256) throw new Error(`${name}: sha256 ${found}, expected ${FILES[name].sha256}`);
}

interface HallmarkEntry { bibtex_key: string; bibtex_type: string; fields: Record<string, string>; label: string; hallucination_type: string | null }

/** HALLMARK has `url` mostly on genuine entries, so it would tell the answer. Its own blind view leaves it out as well. */
const LEAKS: ReadonlySet<string> = new Set(["url"]);

export function readHallmark(jsonl: string): Item[] {
  return jsonl.split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as HallmarkEntry)
    .filter(({ bibtex_key: key }) => !key.startsWith("__canary__"))
    .map(({ bibtex_key: id, bibtex_type: type, fields, label, hallucination_type: kind }) => {
      if (label !== "VALID" && label !== "HALLUCINATED") throw new Error(`${id}: unknown label ${label}`);
      const body = Object.entries(fields).filter(([name]) => !LEAKS.has(name)).map(([name, value]) => `  ${name} = {${value}},\n`).join("");
      return { id, set: "hallmark" as const, truth: label === "VALID" ? "genuine" as const : "wrong" as const, kind: label === "VALID" ? "genuine" : kind ?? "unnamed", bib: `@${type}{${id},\n${body}}\n` };
    });
}

/** The labels come from the table, the entries from the transcription, whose comments repeat older labels and are dropped. */
export function readBadalova(csv: string, bib: string): Item[] {
  const entries = new Map(bib.split(/^(?=@)/m).slice(1).map((part) => {
    const entry = `${part.slice(0, part.search(/^\}/m) + 1)}\n`;
    return [/^@\w+\{([^,]+),/.exec(entry)?.[1] ?? "", entry];
  }));
  return badalovaRows(csv).map((row) => {
    const id = badalovaId(row);
    const [label, entry] = [row["manual_label"]!, entries.get(id)];
    if (label !== "verified" && label !== "problematic") throw new Error(`${id}: unknown label ${label}`);
    if (entry === undefined) throw new Error(`${id}: not transcribed`);
    return { id, set: "badalova-mayr" as const, truth: label === "verified" ? "genuine" as const : "wrong" as const, kind: label === "verified" ? "genuine" : label, bib: entry };
  });
}

export const badalovaId = (row: Record<string, string>): string => `${row["document_id"]}${row["reference_number"]}`.toLowerCase();

export function badalovaRows(csv: string): Record<string, string>[] {
  const [head, ...rows] = parseCsv(csv.replace(/^\uFEFF/, ""));
  return rows.map((row) => Object.fromEntries(head!.map((name, i) => [name, (row[i] ?? "").trim()])));
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [[]];
  for (const [, quoted, plain, end] of text.matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g)) {
    rows.at(-1)!.push(quoted === undefined ? plain! : quoted.replaceAll('""', '"'));
    if (end === "") break;
    if (end !== ",") rows.push([]);
  }
  return rows.filter((row) => row.length > 1);
}
