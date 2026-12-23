// SPDX-License-Identifier: AGPL-3.0-only

// What a person is told about a result, in words. The formats only differ in how they print it.

import type { CheckBibReport, CheckReason, Flag } from "@keraia/schema";
import { type ReportedEntry, type Unread, hidesEntries, isSilence } from "./report.ts";

export interface Finding {
  /** `note` is worth a look and never changes the verdict. */
  level: "fail" | "inconclusive" | "note";
  /** Stable name: the reason, or the flag behind a note. */
  rule: string;
  file: string;
  line?: number;
  /** The key of the entry, if there is one. */
  key?: string;
  /** Complete sentences: why this is so. */
  why: string[];
  /** What the file says next to what the registries say. */
  facts: string[];
  /** What to do about it. */
  advice: string[];
  /** Belongs next to the line in a pull request. The rest would drown it. */
  isUrgent: boolean;
}

/** Only `fail` accuses, and only a registry that answered can lead to it. Nothing here blames a reference for the silence of a registry. */
const REASONS: Partial<Record<CheckReason, string>> = {
  not_found: "No such work was found: every registry that should know it answered, and none has it. Check whether it exists.",
  identifier_not_found: "Its identifier does not exist: the registry that would have issued it says so.",
  identifier_conflict: "Its identifier belongs to another work.",
  title_mismatch: "The title is not the one that is registered.",
  year_mismatch: "The year is not the one that is registered.",
  author_mismatch: "A work with this title is registered, but with other authors.",
  retracted: "The work was retracted.",
  withdrawn: "The work was withdrawn.",
  no_independent_record: "Too few registries know this work to confirm it. This is common for books, theses and reports, and no sign of an error.",
  ambiguous_match: "Several registered works are similar, and the entry does not tell which one is meant.",
  no_identifier: "The entry has too little to look it up by, or no registry keeps notices for such a work.",
  registries_disagree: "The registries disagree about whether the work was retracted.",
  unrecognized_notice: "The publisher attached a notice of an unknown kind to the work.",
  checker_error: "The check itself failed.",
};

const FLAGS: Partial<Record<Flag, string>> = {
  concern: "There are doubts about this work: an expression of concern, or a retraction that was reversed or that only one registry knows.",
  correction: "A correction of this work was published.",
  other_version_retracted: "Another version of this work was retracted.",
  replaced: "The journal replaced the work by a corrected version.",
};

const UNREAD: Record<Unread["code"], (detail: string) => string> = {
  malformed: (detail) => `This part could not be read, so nothing in it was checked: ${detail}.`,
  unclosed: (detail) => `An entry is never closed, so nothing in it was checked: ${detail}.`,
  undefined_macro: (detail) => `The abbreviation ${detail} is not defined, so the field was left empty.`,
  too_long: (detail) => `A value is too long to be one, so the entry was not checked: ${detail}.`,
  invalid_json: (detail) => `The file is not valid JSON: ${detail}.`,
  invalid_item: (detail) => `This is not CSL-JSON, so it was not checked: ${detail}.`,
  missing_file: (detail) => `The file ${detail} is named here and could not be read, so nothing in it was checked.`,
  encoding: (detail) => `${detail.charAt(0).toUpperCase()}${detail.slice(1)}.`,
  no_entries: () => "No reference was found in this file.",
};

/** The worst last: a terminal shows the end. Within a level in the order of the file. */
export function findingsOf(report: CheckBibReport): Finding[] {
  const isWhole = !report.unread.some(hidesEntries);
  const findings = [
    ...report.entries.flatMap((entry) => findingOf(entry, report.offline) ?? []),
    ...report.duplicates.map(({ by, entries }): Finding => {
      const [first, ...others] = entries.map((i) => report.entries[i]!);
      return {
        level: "note", rule: `duplicate_${by}`, ...placeOf(others[0]!), key: others[0]!.key, isUrgent: false, facts: [], advice: [],
        why: [by === "key" ? `${entries.length} entries have this key; the first is at ${first!.file}:${first!.line ?? "?"}.` : `This is the same work as ${[first!, ...others.slice(1)].map(({ key }) => key).join(", ")}.`],
      };
    }),
    ...report.unread.map((unread): Finding => ({
      level: hidesEntries(unread) ? "inconclusive" : "note", rule: unread.code, ...placeOf(unread), why: [UNREAD[unread.code](unread.detail)], facts: [], advice: [], isUrgent: hidesEntries(unread),
    })),
    ...report.undefinedKeys.map(({ key, ...place }): Finding => ({
      level: isWhole ? "fail" : "inconclusive", rule: "undefined_key", ...placeOf(place), key, facts: [], advice: [], isUrgent: true,
      why: [isWhole ? "This key is cited, and no entry has it." : "No entry with this key was found, but a part of the bibliography could not be read."],
    })),
  ];
  return (["note", "inconclusive", "fail"] as const).flatMap((level) => findings.filter((finding) => finding.level === level));
}

const placeOf = ({ file, line }: { file: string; line?: number | undefined }) => ({ file, ...(line !== undefined && { line }) });

function findingOf(entry: ReportedEntry, offline: boolean): Finding | undefined {
  const { key, verdict, reasons, flags, differences, corrections, notices, found, silent } = entry;
  const flagged = flags.filter((flag) => FLAGS[flag] !== undefined);
  if (verdict === "pass" && flagged.length === 0 && differences.length === 0 && corrections.length === 0) return undefined;

  // As long as somebody has not answered, it is too early to say that nobody knows the work.
  const isSilent = verdict === "inconclusive" && (silent.length > 0 || reasons.some(isSilence));
  const why = [
    ...reasons.filter((reason) => !isSilence(reason) && !(isSilent && reason === "no_independent_record")).map((reason) => REASONS[reason] ?? `The check gave the reason ${reason}.`),
    ...(isSilent ? [`${offline ? "Nobody was asked, and the stored answers do not decide it." : `${silent.length > 0 ? silent.join(", ") : "A registry"} did not answer.`} This says nothing about the reference.`] : []),
  ];
  const facts = [
    ...differences.map(({ field, claimed, registered, registry, detail }) =>
      field === "identifier" ? `${claimed} is registered for "${registered}" (${registry})`
        : field === "authors" ? `authors: ${detail ?? `${registered} are registered`} (${registry})`
          : `${field}: "${claimed}" here, "${registered}" registered (${registry})`),
    ...notices.filter(({ effect }) => effect !== "none").map(({ effect, type, date, doi, record }) => `notice: ${[type === "title" ? `the registered title says ${effect}` : type, date, doi && `doi:${doi}`, record && `Retraction Watch ${record}`].filter(Boolean).join(", ")}`),
    // Next to an entry that agrees with nothing, the closest work helps to see what may have been meant.
    ...(verdict !== "pass" && corrections.length === 0 && !reasons.some((reason) => reason === "retracted" || reason === "withdrawn") ? found.slice(0, 1).map(({ title, authors, year, ids }) => `closest: "${title}" by ${some(authors)}${year === undefined ? "" : `, ${year}`}${ids[0] === undefined ? "" : `, ${ids[0]}`}`) : []),
  ];
  const advice = corrections.map(({ field, value, why: cause }) =>
    field === "entry" ? `cite ${value} instead: ${cause === "published_version" ? "the preprint was published there" : "it is the newer version"}` : `${cause === "missing" ? "add" : "set"} ${field} = {${value}}`);
  return {
    level: verdict === "pass" ? "note" : verdict, rule: reasons[0] ?? flagged[0] ?? flags[0] ?? "suggestion", ...placeOf(entry), key,
    why: [...why, ...flagged.map((flag) => FLAGS[flag]!)], facts, advice, isUrgent: verdict !== "pass" || flagged.length > 0,
  };
}

const some = (names: readonly string[]): string => (names.length === 0 ? "unknown authors" : names.length > 3 ? `${names[0]} and ${names.length - 1} others` : names.join(", "));
