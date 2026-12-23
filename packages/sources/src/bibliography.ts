// SPDX-License-Identifier: AGPL-3.0-only

import { sha256 } from "@keraia/kernel/core";
import { type CslItem, cslItem } from "@keraia/kernel/registry";
import type { AlgorithmId, BibliographyEntry, EventData, Sha256 } from "@keraia/schema";
import { bibtexToCsl } from "./bib-csl.ts";
import { type BibEntry, type BibProblem, inherit, parseBibtex, standardMacros } from "./bibtex.ts";
import { parseTex } from "./tex.ts";

/** Reading a bibliography is not repeated by `verify`, but its version is recorded with the entries. */
export const BIBLIOGRAPHY_PARSER: AlgorithmId = "bibliography@1";

export interface ParsedEntry {
  key: string;
  csl: CslItem;
  /** Line in `file`, where the format has lines. */
  line?: number;
  file: string;
}

export interface ParsedBibliography {
  format: "bib" | "tex" | "csl-json";
  /** Hash of the file that was given, not of the ones it names. */
  sha256: Sha256;
  entries: ParsedEntry[];
  /** What could not be read. Never empty when an entry was dropped. */
  problems: (Omit<BibProblem, "code"> & { code: BibProblem["code"] | "invalid_json" | "missing_file" | "invalid_item" | "encoding" | "no_entries"; file: string })[];
  /** For `.tex`: every key that is cited, once per place. */
  citations?: { key: string; line: number; file: string }[];
}

export interface BibliographyFile {
  /** Name for messages; its extension decides the format. */
  path: string;
  content: Uint8Array | string;
}

const isTex = (path: string): boolean => /\.(?:tex|bbl|ltx)$/i.test(path);
/** Every LaTeX has these lists of abbreviated journals, so nobody puts them next to a paper. */
const INSTALLED = /^IEEE(?:abrv|full)\.bib$/;

/**
 * Reads a `.bib`, `.tex`, `.bbl` or CSL-JSON file. `open` gives access to the files a `.tex` names with
 * `\bibliography`, `\input` and the like, and returns `undefined` for the ones that do not exist.
 */
export function readBibliography({ path, content }: BibliographyFile, open: (path: string) => Uint8Array | string | undefined = () => undefined): ParsedBibliography {
  const result: ParsedBibliography = { format: isTex(path) ? "tex" : /\.json$/i.test(path) ? "csl-json" : "bib", sha256: sha256(content), entries: [], problems: [] };
  const macros = standardMacros();
  const inherited: BibEntry[] = [];
  const problem = (code: ParsedBibliography["problems"][number]["code"], detail: string, file = path) => { result.problems.push({ line: 1, code, detail, file }); };
  const textOf = (bytes: Uint8Array | string, file: string): string => {
    const { text, isGarbled } = decode(bytes);
    if (isGarbled) problem("encoding", "the encoding of the file is unknown, its text outside of ASCII is left out; save it as UTF-8", file);
    return text;
  };
  const addBibtex = (file: string, text: string) => {
    const { entries, problems } = parseBibtex(text, macros);
    inherited.push(...entries);
    // The volume of an entry may stand in a later file, so the entry is only read when all are there.
    result.entries.push(...entries.map((entry) => ({ key: entry.key, get csl() { return bibtexToCsl(entry); }, line: entry.line, file })));
    result.problems.push(...problems.map((one) => ({ ...one, file })));
  };
  const seen = new Set<string>();
  const missing: string[] = [];
  const visit = (name: string, isLatex: boolean, given = open(name)): void => {
    if (seen.has(name)) return;
    seen.add(name);
    if (given === undefined) { if (!INSTALLED.test(name)) missing.push(name); return; }
    const text = textOf(given, name);
    if (!isLatex) { addBibtex(name, text); return; }
    const tex = parseTex(text);
    result.citations?.push(...tex.citations.map((citation) => ({ ...citation, file: name })));
    result.entries.push(...tex.entries.map((entry) => ({ ...entry, file: name })));
    for (const part of tex.inputs) visit(part, true);
    for (const part of tex.bibliographies) visit(part, false);
  };

  if (result.format === "csl-json") addCslJson(result, path, textOf(content, path));
  else {
    if (result.format === "tex") result.citations = [];
    visit(path, isTex(path), content);
  }
  // Papers are often passed on with the list that BibTeX made, but without the .bib it was made from.
  const list = path.replace(/\.tex$/i, ".bbl");
  if (list !== path && !seen.has(list) && (result.entries.length === 0 || missing.some((name) => /\.bib$/i.test(name))) && open(list) !== undefined) {
    const known = new Set(result.entries.map(({ key }) => key));
    visit(list, true);
    result.entries = result.entries.filter(({ key, file }) => file !== list || !known.has(key));
    missing.splice(0, missing.length, ...missing.filter((name) => !/\.bib$/i.test(name)));
  }
  for (const name of missing) problem("missing_file", name);
  inherit(inherited);
  result.entries = result.entries.map((entry) => ({ ...entry }));
  const isExpected = result.format !== "tex" || /\.bbl$/i.test(path) || result.citations!.length > 0;
  if (isExpected && result.entries.length === 0 && result.problems.length === 0) problem("no_entries", "nothing in it reads like an entry");
  return result;
}

/** The facts of `bibliography.recorded`, and what belongs into its `entries` blob. */
export function bibliographyRecord({ format, sha256, entries, problems, citations }: ParsedBibliography): { facts: Omit<EventData<"bibliography.recorded">, "bibliography" | "entries">; entries: BibliographyEntry[] } {
  return {
    facts: {
      file: sha256, format, parser: BIBLIOGRAPHY_PARSER, count: entries.length, ...(citations && { citeKeys: [...new Set(citations.map(({ key }) => key))] }),
      ...(problems.length > 0 && { problems: problems.map(({ line, code }) => ({ line, code })) }),
    },
    entries: entries.map(({ key, csl }) => ({ key, csl: { ...csl } })),
  };
}

/** JabRef and LaTeX say which encoding a file has. */
const DECLARED = /^%\s*Encoding:\s*([\w-]+)|\\usepackage\s*\[([\w-]+)\]\s*\{inputenc\}/m;

/**
 * Old files are in the encoding of their country and rarely say in which. A guess that is wrong turns a title into
 * words that no registry knows, so what cannot be told apart is left out: `\ufffd` stands in its place.
 */
function decode(content: Uint8Array | string): { text: string; isGarbled?: true } {
  if (typeof content === "string") return { text: content.toWellFormed() };
  const read = (encoding: string): string | undefined => {
    try {
      return new TextDecoder(encoding as "utf-8", { fatal: true }).decode(content);
    } catch {
      return undefined;
    }
  };
  const mark = (content[0] ?? 0) * 256 + (content[1] ?? 0);
  const wide = mark === 0xfffe ? read("utf-16le") : mark === 0xfeff ? read("utf-16be") : read("utf-8");
  if (wide !== undefined) return { text: wide };
  const bytes = Buffer.from(content).toString("latin1");
  const [, jabref, inputenc] = DECLARED.exec(bytes) ?? [];
  const declared = /^utf/i.test(jabref ?? inputenc ?? "utf") ? undefined : read((jabref ?? inputenc)!.replace(/^ISO8859_/i, "iso-8859-"));
  if (declared !== undefined) return { text: declared };
  const high = bytes.match(/[\x80-\xff]/g)!.length;
  // Accented letters stand alone between others. Words of Cyrillic letters are runs, and in Windows-1251 nearly all of them are lower case.
  if ((bytes.match(/[\x80-\xff]{3,}/g) ?? []).join("").length < high / 5) return { text: new TextDecoder("windows-1252").decode(content) };
  if (bytes.match(/[\xe0-\xff]/g)!.length > high * 0.7) return { text: new TextDecoder("windows-1251").decode(content) };
  return { text: bytes.replace(/[\x80-\xff]+/g, "\ufffd"), isGarbled: true };
}

function addCslJson(result: ParsedBibliography, file: string, text: string): void {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\ufeff/, ""));
  } catch (error) {
    result.problems.push({ line: 1, code: "invalid_json", detail: (error as Error).message, file });
    return;
  }
  const items: unknown[] = Array.isArray(value) ? value : Array.isArray((value as { items?: unknown } | null)?.items) ? (value as { items: unknown[] }).items : [value];
  for (const [i, item] of items.entries()) {
    try {
      const { id, "citation-key": key } = Object(item) as Record<string, unknown>;
      result.entries.push({ key: String(key ?? id ?? ""), csl: cslItem(item), file });
    } catch {
      result.problems.push({ line: 1, code: "invalid_item", detail: `item ${i}`, file });
    }
  }
}
