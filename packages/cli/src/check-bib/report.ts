// SPDX-License-Identifier: AGPL-3.0-only

import { KERNEL_VERSION } from "@keraia/kernel/core";
import type { CheckBibReport, CheckReason, Verdict } from "@keraia/schema";
import type { BibliographyReport, CheckedEntry, ParsedBibliography } from "@keraia/sources";

export type Unread = CheckBibReport["unread"][number];
export type ReportedEntry = CheckBibReport["entries"][number];

/** An abbreviation nobody defined leaves one field empty. Everything else means that a part of the file went unchecked. */
export const hidesEntries = ({ code }: Pick<Unread, "code">): boolean => code !== "undefined_macro";

/** Reasons that say something about a registry and nothing about the reference. */
export const isSilence = (reason: CheckReason): boolean => reason === "offline" || reason === "timeout" || reason === "registry_unavailable" || reason === "text_unavailable";

/** The result as it is published. `path` is what the person typed, `place` turns the name of a file inside the bibliography into one for the reader. */
export function reportOf({ path, bibliography, uncited, result, now, offline, place }: { path: string; bibliography: ParsedBibliography; uncited: string[]; result: BibliographyReport; now: number; offline: boolean; place: (file: string) => string }): CheckBibReport {
  const entries = result.entries.map((entry) => entryOf(entry, place));
  const unread: Unread[] = result.problems.map(({ code, detail, file, line }) => ({ code, detail, file: place(file), line }));
  const { fail, inconclusive } = result.summary;
  const isWhole = !unread.some(hidesEntries);
  // A key may be defined in what could not be read. Only a whole bibliography shows that it is not.
  const verdict: Verdict = fail > 0 || (isWhole && result.undefinedKeys.length > 0) ? "fail" : inconclusive > 0 || !isWhole ? "inconclusive" : "pass";
  const times = result.entries.flatMap(({ checks }) => checks).flatMap(({ responses }) => responses ?? []).filter((response) => response.fetch.outcome !== "undetermined").map((response) => response.fetch.at).sort();
  return {
    format: "keraia/check-bib@1", version: KERNEL_VERSION,
    file: { path, sha256: bibliography.sha256, format: bibliography.format },
    checkedAt: new Date(now).toISOString(), offline, ...(times.length > 0 && { answered: { from: times[0]!, to: times.at(-1)! } }),
    verdict, repeat: entries.some((entry) => entry.verdict === "inconclusive" && (entry.silent.length > 0 || entry.reasons.some(isSilence))),
    counts: result.summary, entries, unread,
    undefinedKeys: result.undefinedKeys.map(({ key, line, file }) => ({ key, file: place(file), line })),
    uncitedKeys: uncited, duplicates: result.duplicates,
  };
}

function entryOf({ entry: { key, csl, line, file }, verdict, reasons, flags, checks, resolved, differences, corrections, notices, found, silent }: CheckedEntry, place: (file: string) => string): ReportedEntry {
  return {
    key, file: place(file), ...(line !== undefined && { line }), ...(csl.title !== undefined && { title: csl.title }), verdict, reasons, flags,
    checks: checks.map((check) => ({ code: check.code, algorithm: check.algorithm, verdict: check.verdict, ...("reason" in check && { reason: check.reason }) })),
    ...(resolved !== undefined && { resolved }), differences: differences.map(withoutUnknownSource), corrections: corrections.map(withoutUnknownSource), notices, found, silent,
  };
}

const withoutUnknownSource = <T extends { source: string | undefined }>({ source, ...rest }: T) => ({ ...rest, ...(source !== undefined && { source }) });

export type ExitCode = 0 | 1 | 2 | 3;

export function exitCodeOf({ verdict, repeat }: Pick<CheckBibReport, "verdict" | "repeat">, failOn: "fail" | "inconclusive" | "never"): ExitCode {
  if (verdict === "pass" || failOn === "never") return 0;
  if (verdict === "fail") return 1;
  return failOn === "fail" ? 0 : repeat ? 3 : 2;
}
