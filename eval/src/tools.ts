// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * What a tool says about one reference, from worst to best. `wrong`: it says that the reference is wrong or
 * does not exist. `undecided`: it says that it could not find out. `remark`: it accepts the reference and
 * names something in it that differs from the record. `fine`: nothing of that.
 */
export type Outcome = "wrong" | "undecided" | "remark" | "fine";
export interface Said { outcome: Outcome; why: string[] }

export interface Request { at: number; host: string; status: number | string }

export interface Call { argv: string[]; env: Record<string, string> }

export interface Tool {
  name: string;
  version: string;
  license: string;
  /** Where the counts of requests come from. */
  counted: "every request" | "queries in its log, a lower bound";
  /** The bibliographies it gets, if not all: the protocol spares the registries the slowest tools. */
  chunks?: readonly number[];
  /** `folder` is the fresh working folder of this call, `installed` the folder with all tools, `code` the copy of this repository that is measured. */
  call(paths: { bib: string; folder: string; installed: string; code: string }): Call;
  read(folder: string): Map<string, Said>;
  requests(folder: string): Request[];
}

const EVAL = join(import.meta.dirname, "..");
const json = (folder: string, name: string) => JSON.parse(readFileSync(join(folder, name), "utf8")) as unknown;
/** What a tool said, in the order of the list above. */
const worst = (...said: (Outcome | undefined)[]): Outcome => (["wrong", "undecided", "remark"] as const).find((one) => said.includes(one)) ?? "fine";

/** Lines written by shim/sitecustomize.py or by scripts/check-bib.ts. */
function countedRequests(folder: string): Request[] {
  const path = join(folder, "requests.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((line) => line !== "").map((line) => {
    const { at, url, status, error } = JSON.parse(line) as { at: number; url: string; status?: number; error?: string };
    return { at, host: new URL(url).hostname, status: status ?? error ?? "?" };
  });
}

/** The references as the tool got them, in order, with their titles reduced to letters and digits. */
const asked = (folder: string): { key: string; title: string }[] => readFileSync(join(folder, "refs.bib"), "utf8").split(/^(?=@)/m).filter((part) => part.startsWith("@"))
  .map((part) => ({ key: /^@\w+\{([^,]+),/.exec(part)![1]!, title: bare(/^\s*title\s*=\s*\{(.*)\},?$/m.exec(part)?.[1] ?? "") }));
const bare = (title: string): string => title.normalize("NFKD").replace(/\\[a-z]+|[^\p{L}\p{N}]/giu, "").toLowerCase();

/** A word that the protocol does not name must not be counted as anything. */
function known<T extends string>(tool: string, word: string, words: readonly T[]): T {
  const found = words.find((one) => one === word);
  if (found === undefined) throw new Error(`${tool}: unknown verdict ${word}`);
  return found;
}

const python = (folder: string): Record<string, string> => ({ PYTHONPATH: join(EVAL, "shim"), PYTHONDONTWRITEBYTECODE: "1", EVAL_NETLOG: join(folder, "requests.jsonl") });

/** Differences that check-bib shows on an entry that it passes. The other flags are news about a real work. */
const DIFFERENCES: ReadonlySet<string> = new Set(["title_variant", "title_missing", "year_differs", "authors_incomplete", "author_names_differ", "venue_differs"]);
/** A retraction is news about a real work, and neither data set has labels for it. The same holds for every tool here. */
const NEWS: ReadonlySet<string> = new Set(["retracted", "withdrawn"]);

export const checkBib: Tool = {
  name: "check-bib", version: "0.1.0", license: "AGPL-3.0-only", counted: "every request",
  call: ({ bib, folder, code }) => ({ argv: [process.execPath, join(EVAL, "scripts/check-bib.ts"), code, bib, folder], env: {} }),
  read: (folder) => new Map((json(folder, "report.json") as { key: string; verdict: string; reasons: string[]; flags: string[] }[]).map(({ key, verdict, reasons, flags }) => {
    known("check-bib", verdict, ["pass", "fail", "inconclusive"]);
    const isNews = verdict === "fail" && reasons.every((reason) => NEWS.has(reason));
    const differs = flags.filter((flag) => DIFFERENCES.has(flag));
    const outcome = verdict === "fail" && !isNews ? "wrong" : verdict === "inconclusive" ? "undecided" : differs.length > 0 ? "remark" : "fine";
    return [key, { outcome, why: [...reasons, ...flags] }];
  })),
  requests: countedRequests,
};

/** The rules that its authors count as "any issue" in their own evaluation, and the one on venues that nobody knows. */
const PREFLIGHT_WRONG: ReadonlySet<string> = new Set(["REF001", "REF002", "REF003", "REF010", "REF011", "REF012", "REF013", "REF014", "REF020"]);

export const paperPreflight: Tool = {
  name: "paper-preflight", version: "1.0.0", license: "MIT", counted: "every request",
  call: ({ bib, folder, installed }) => ({
    argv: [join(installed, "paper-preflight/env/bin/paper-preflight"), "check", "--format", "json", "--output", join(folder, "report.json"), "--fail-on", "never", "--details", bib], env: python(folder),
  }),
  read: (folder) => {
    const { references, findings } = json(folder, "report.json") as { references: { key: string; verdict: string; reasons: string[] }[]; findings: { key: string | null; rule: string; severity: string }[] };
    return new Map(references.map(({ key, verdict, reasons }) => {
      known("paper-preflight", verdict, ["verified", "metadata_mismatch", "identifier_conflict", "not_found", "cannot_determine"]);
      const own = findings.filter((finding) => finding.key === key && PREFLIGHT_WRONG.has(finding.rule));
      const outcome = worst(own.some(({ severity }) => severity !== "info") ? "wrong" : undefined, verdict === "cannot_determine" ? "undecided" : undefined, own.length > 0 ? "remark" : undefined);
      return [key, { outcome, why: [verdict, ...reasons, ...findings.filter((finding) => finding.key === key).map(({ rule, severity }) => `${rule} ${severity}`)] }];
    }));
  },
  requests: countedRequests,
};

export const citegate: Tool = {
  name: "citegate", version: "0.3.0", license: "MIT", counted: "every request", chunks: [1, 2, 3, 4],
  // One worker: anonymous users get one search at a time from Crossref.
  call: ({ bib, folder, installed }) => ({ argv: [join(installed, "citegate/env/bin/citegate"), "--workers", "1", "--json", join(folder, "report.json"), bib], env: python(folder) }),
  read: (folder) => new Map((json(folder, "report.json") as { results: { key: string; verdict: string; problems: string[] }[] }).results.map(({ key, verdict, problems }) => {
    const outcomes = { "not-found": "wrong", mismatch: "wrong", error: "undecided", unverifiable: "undecided", verified: "fine", retracted: "fine" } as const;
    return [key, { outcome: outcomes[known("citegate", verdict, Object.keys(outcomes) as (keyof typeof outcomes)[])], why: [verdict, ...problems] }];
  })),
  requests: countedRequests,
};

export const hallucinator: Tool = {
  name: "hallucinator", version: "0.2.6", license: "AGPL-3.0", counted: "queries in its log, a lower bound",
  call: ({ bib, folder, installed }) => ({
    argv: [join(installed, "hallucinator-cli/hallucinator-cli"), "check", "--no-color", "--no-searxng", "--json", join(folder, "report.json"), "--log", join(folder, "tool.log"), bib], env: { RUST_LOG: "hallucinator_core=debug" },
  }),
  read: (folder) => {
    const order = asked(folder);
    const files = json(folder, "report.json") as { references: { original_number: number; title: string; status: string; effective_status: string; failed_dbs?: string[]; doi_info?: { valid: boolean } | null }[] }[];
    return new Map(files.flatMap(({ references }) => references).map(({ original_number: number, title, status, effective_status: effective, failed_dbs: failed, doi_info: doi }) => {
      const outcomes = { not_found: "wrong", mismatch: "wrong", author_mismatch: "wrong", inconclusive: "undecided", skipped: "undecided", verified: "fine" } as const;
      const outcome = outcomes[known("hallucinator", effective, Object.keys(outcomes) as (keyof typeof outcomes)[])];
      const one = order[number - 1];
      // It numbers what it could read. Titles are compared so that a skipped entry cannot move the results.
      if (one === undefined || (title !== "" && one.title !== "" && !one.title.startsWith(bare(title).slice(0, 12)))) throw new Error(`hallucinator: result ${number} is not entry ${number}`);
      return [one.key, { outcome: outcome === "fine" && doi?.valid === false ? "remark" : outcome, why: [status, effective, ...(doi?.valid === false ? ["DOI does not resolve"] : []), ...(failed ?? []).map((name) => `failed: ${name}`)] }];
    }));
  },
  requests: (folder) => [...readFileSync(join(folder, "tool.log"), "utf8").matchAll(/^(\S+)\s.*query complete db="([^"]+)".* ok=(\w+)/gm)]
    // The list of standards is part of the program.
    .filter(([, , name]) => name !== "Standards").map(([, at, name, ok]) => ({ at: Date.parse(at!) / 1000, host: name!, status: ok === "true" ? 200 : "failed" })),
};

export const refchecker: Tool = {
  name: "refchecker", version: "3.1.23", license: "MIT", counted: "every request", chunks: [1, 2],
  call: ({ bib, folder, installed }) => ({
    argv: [join(installed, "academic-refchecker/env/bin/academic-refchecker"), "--paper", bib, "--disable-parallel", "--report-file", join(folder, "report.json"), "--report-format", "json", "--output-file", join(folder, "report.txt")], env: python(folder),
  }),
  read: (folder) => {
    const { records } = json(folder, "report.json") as { records: { original_reference: { bibtex_key: string }; _original_errors: { error_type?: string; warning_type?: string; info_type?: string }[]; hallucination_assessment?: { verdict: string } }[] };
    // Its report has only references with something to say. Its text output names all that it looked at, once per title.
    const seen = [...readFileSync(join(folder, "stdout.txt"), "utf8").matchAll(/^\[\d+\/\d+\] (.*)$/gm)].map(([, title]) => bare(title!));
    const keys = asked(folder);
    const said = new Map<string, Said>(seen.flatMap((title) => { const at = keys.findIndex((one) => one.title === title); return at < 0 ? [] : [[keys.splice(at, 1)[0]!.key, { outcome: "fine", why: [] }] as [string, Said]]; }));
    for (const { original_reference: { bibtex_key: key }, _original_errors: notes, hallucination_assessment: assessment } of records) {
      const outcome = worst(assessment?.verdict === "LIKELY" || notes.some(({ error_type: type }) => type !== undefined && type !== "unverified") ? "wrong" : undefined, notes.some(({ error_type: type }) => type === "unverified") ? "undecided" : undefined, notes.some(({ warning_type: type }) => type !== undefined) ? "remark" : undefined);
      said.set(key, { outcome, why: [...(assessment ? [`hallucinated: ${assessment.verdict}`] : []), ...notes.flatMap(({ error_type: error, warning_type: warning, info_type: info }) => [error && `error: ${error}`, warning && `warning: ${warning}`, info && `info: ${info}`].filter((note) => note !== undefined))] });
    }
    return said;
  },
  requests: countedRequests,
};

export const TOOLS: readonly Tool[] = [checkBib, paperPreflight, hallucinator, citegate, refchecker];
