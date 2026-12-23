// SPDX-License-Identifier: AGPL-3.0-only

import { type Answers, type CheckDraft, type Comparison, type EntryStatus, type Notice, type WorkRecord, deriveEntry, entryChecks, nameOf, requestFor } from "@keraia/kernel/registry";
import type { CheckReason, Flag, RegistryName, SourceId, Verdict } from "@keraia/schema";
import type { ParsedBibliography, ParsedEntry } from "./bibliography.ts";
import { type RegistryClient, settle } from "./client.ts";

export type EntryField = "title" | "authors" | "year" | "venue" | "identifier";

/** One field of the entry that is not as registered. */
export interface Difference {
  field: EntryField;
  /** `error` is what failed the entry; the rest is worth a look. */
  severity: "error" | "note";
  claimed: string;
  registered: string;
  registry: RegistryName;
  source: SourceId | undefined;
  /** What exactly differs: changed words, foreign or missing authors. */
  detail?: string;
}

/** A change that would make the entry agree with a registry. Never applied by the check itself. */
export interface Correction {
  field: "title" | "author" | "year" | "doi" | "eprint" | "entry";
  /** New value of the field; for `entry` the ID of the work to cite instead. */
  value: string;
  why: "wrong" | "missing" | "published_version" | "newer_version";
  registry: RegistryName;
  source: SourceId | undefined;
}

export interface FoundWork { registry: RegistryName; ids: SourceId[]; title: string; authors: string[]; year?: number; venue?: string }

export interface CheckedEntry {
  /** Position in the parsed bibliography: keys may repeat. */
  index: number;
  entry: ParsedEntry;
  /** `fail` or `inconclusive` if the identity or the retraction check is. D-VERSION is advice. */
  verdict: Verdict;
  /** Reasons of the checks that keep the entry from passing. */
  reasons: CheckReason[];
  flags: Flag[];
  /** D-ID, D-RETRACT and D-VERSION with the responses they were derived from, ready for `check.recorded`. */
  checks: CheckDraft[];
  resolved?: SourceId;
  ids: SourceId[];
  differences: Difference[];
  corrections: Correction[];
  /** What the publisher or arXiv announced about the cited form, with the DOI of the notice and its number in Retraction Watch. */
  notices: Notice[];
  /** The closest records, for the reader. */
  found: FoundWork[];
  /** Registries that did not answer a question this result depends on. */
  silent: RegistryName[];
}

export interface BibliographyReport {
  entries: CheckedEntry[];
  summary: { total: number; pass: number; fail: number; inconclusive: number };
  /** Keys that are cited but defined nowhere: always an error of the document. */
  undefinedKeys: { key: string; line: number; file: string }[];
  uncitedKeys: string[];
  /** Entries with one key, or different keys for one work. */
  duplicates: { by: "key" | "work"; entries: number[] }[];
  /** Entries that could not be read at all, copied from the parsed bibliography. */
  problems: ParsedBibliography["problems"];
}

/**
 * Checks every entry against the registries. Sends DOIs, arXiv IDs, titles, the surname of the first
 * author and the name of the journal to them, and nothing else. `client.answers` holds all responses afterwards.
 */
export async function checkBibliography(bibliography: ParsedBibliography, client: RegistryClient, onProgress?: (done: number, total: number) => void): Promise<BibliographyReport> {
  const total = bibliography.entries.length;
  const statuses = await settle(client, bibliography.entries.map(({ csl }) => (answers: Answers) => deriveEntry(csl, answers)), (done) => onProgress?.(done, total));
  const entries = statuses.map((status, index) => describeEntry(status, bibliography.entries[index]!, index));
  const count = (verdict: Verdict) => entries.filter((entry) => entry.verdict === verdict).length;
  const defined = new Set(bibliography.entries.map(({ key }) => key));
  const cited = bibliography.citations && new Set(bibliography.citations.map(({ key }) => key));
  return {
    entries, summary: { total, pass: count("pass"), fail: count("fail"), inconclusive: count("inconclusive") },
    undefinedKeys: (bibliography.citations ?? []).filter(({ key }) => !defined.has(key)), uncitedKeys: cited ? [...defined].filter((key) => !cited.has(key)) : [],
    duplicates: [...findDuplicates("key", bibliography.entries.map(({ key }) => (key === "" ? [] : [key.toLowerCase()]))), ...findDuplicates("work", statuses.map(formsOf))], problems: bibliography.problems,
  };
}

export function describeEntry(status: EntryStatus, entry: ParsedEntry, index: number): CheckedEntry {
  const { identity, retraction, version, verdict, ids } = status;
  // Without a known work nobody was asked about retractions, and that is no reason of its own.
  const wasLookedUp = retraction.evidence.length > 0 || identity.verdict === "pass";
  const failing = [identity, ...(wasLookedUp ? [retraction] : [])].filter((check) => check.verdict !== "pass");
  // A failure is explained by the checks that failed, not by the ones that stayed open next to it.
  const reasons = failing.filter((check) => check.verdict === verdict).map(({ reason }) => reason ?? "checker_error");
  const best = nearest(status);
  // A failure rests on the answers that came, so silence matters only to what stays undecided.
  const undecided = failing.filter((check) => check.verdict === "inconclusive").flatMap(({ evidence }) => evidence.filter((response) => response.fetch.outcome === "undetermined"));
  const silent = [...new Set([...status.open.map((question) => requestFor(question).registry), ...undecided.map(({ registry }) => registry)])];
  return {
    index, entry, verdict, reasons: [...new Set(reasons)], flags: [...new Set([...identity.flags, ...retraction.flags, ...version.flags])], checks: entryChecks(status),
    ...(identity.resolved !== undefined && { resolved: identity.resolved }), ids, differences: best ? differencesOf(status, best) : [], corrections: correctionsOf(status, entry, best), notices: retraction.notices,
    found: identity.comparisons.slice(0, 5).map(({ work }) => foundWork(work)), silent,
  };
}

const foundWork = (work: WorkRecord): FoundWork => ({
  registry: work.registry, ids: work.ids, title: work.titles[0] ?? "", authors: work.authors.map(nameOf),
  ...(work.years[0] !== undefined && { year: work.years[0] }), ...(work.venues[0] !== undefined && { venue: work.venues[0] }),
});

/** The record the entry is shown against: the work it resolved to, or the one that was probably meant. */
function nearest({ identity }: EntryStatus): Comparison | undefined {
  const { comparisons, resolved, suggestion } = identity;
  return comparisons.find(({ work }) => (suggestion ? work === suggestion : resolved !== undefined && work.ids.includes(resolved))) ?? comparisons[0];
}

function differencesOf({ claim, identity }: EntryStatus, best: Comparison): Difference[] {
  const differences: Difference[] = [];
  const add = (field: EntryField, severity: Difference["severity"], claimed: string, registered: string, { work }: Comparison, detail?: string) =>
    differences.push({ field, severity, claimed, registered, registry: work.registry, source: work.ids[0], ...(detail !== undefined && detail !== "" && { detail }) });
  const failed = identity.verdict === "fail";

  // The identifier leads to another work: show which one, next to the work that was meant.
  for (const doi of identity.stated) {
    const owner = identity.comparisons.find(({ work, fit }) => fit === "other" && work.ids.some((id) => id.endsWith(doi) || id === `arxiv:${doi.slice("10.48550/arxiv.".length)}`));
    if (owner) add("identifier", failed ? "error" : "note", doi, owner.work.titles[0] ?? "", owner, failed ? "this identifier belongs to another work" : "registered under another title");
  }
  if (best.fit === "other") return differences;
  const { title, authors, year, venue, work } = best;
  if (title.status !== "same" && title.status !== "unknown") add("title", failed && best.fit === "title" ? "error" : "note", claim.title ?? "", title.registered ?? "", best, title.kind === "subtitle" ? "a part of it is missing on one side" : title.changed.map(([mine, theirs]) => `"${mine}" → "${theirs}"`).join(", "));
  if (authors.extra.length + authors.omitted.length + authors.renamed.length > 0 && authors.status !== "same" || authors.reordered || authors.renamed.length > 0) {
    const listed = (label: string, names: string[]) => (names.length === 0 ? [] : [`${label}: ${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}`]);
    add("authors", failed && best.fit === "authors" ? "error" : "note", claim.authors.map(nameOf).join(", "), work.authors.map(nameOf).join(", "), best,
      [...listed("not registered", authors.extra), ...listed("left out", authors.omitted), ...listed("written differently", authors.renamed.map(([mine, theirs]) => `${mine} / ${theirs}`)), ...(authors.reordered ? ["in another order"] : [])].join("; "));
  }
  if (year === "near" || year === "far") add("year", failed && best.fit === "year" ? "error" : "note", String(claim.year ?? ""), work.years.join(", "), best);
  if (venue === "different") add("venue", "note", claim.venue ?? "", work.venues[0] ?? "", best);
  return differences;
}

function correctionsOf({ claim, identity, version }: EntryStatus, { csl }: ParsedEntry, best: Comparison | undefined): Correction[] {
  const corrections: Correction[] = [];
  // Other people wrote it in another year: a namesake, whose fields would correct nothing.
  const isNamesake = best?.authors.status === "different" && best.year === "far";
  if (best && best.fit !== "other" && !isNamesake && (identity.verdict === "pass" || (identity.verdict === "fail" && identity.suggestion))) {
    const { work, title, authors, year } = best;
    const add = (field: Correction["field"], value: string | undefined, why: Correction["why"]) => { if (value !== undefined && value !== "") corrections.push({ field, value, why, registry: work.registry, source: work.ids[0] }); };
    const doi = work.ids.find((id) => id.startsWith("doi:"))?.slice(4);
    const arxiv = work.ids.find((id) => id.startsWith("arxiv:"))?.slice(6);
    if (title.status === "close" || (title.status === "variant" && title.kind === "spelling") || title.status === "unknown") add("title", title.registered ?? work.titles[0], csl.title === undefined ? "missing" : "wrong");
    if (authors.status === "mismatch" || authors.status === "different") add("author", work.authors.map((person) => ("literal" in person ? `{${person.literal}}` : person.given === undefined ? person.family : `${person.family}, ${person.given}`)).join(" and "), "wrong");
    if (year === "far") add("year", work.years[0]?.toString(), "wrong");
    const wrongId = identity.reason === "identifier_conflict" || identity.reason === "identifier_not_found";
    if (wrongId) { if (doi !== undefined) add("doi", doi, "wrong"); else add("eprint", arxiv, "wrong"); }
    else if (claim.dois.length === 0) { if (doi !== undefined) add("doi", doi, "missing"); else add("eprint", arxiv, "missing"); }
  }
  if (version.published && version.resolved !== undefined) corrections.push({ field: "entry", value: version.resolved, why: "published_version", registry: version.published.registry, source: version.resolved });
  return corrections;
}

/** The IDs of the work an entry resolved to, in all the forms that registries link: one entry may cite the preprint, another the article. */
const formsOf = ({ identity, version }: EntryStatus): string[] => (identity.resolved === undefined ? [] : [identity.resolved, ...(version.resolved ? [version.resolved] : []), ...identity.works.filter(({ ids }) => ids.includes(identity.resolved!)).flatMap(({ ids, published }) => [...ids, ...published])]);

function findDuplicates(by: "key" | "work", names: string[][]): BibliographyReport["duplicates"] {
  const groupOf = new Map<string, { names: string[]; entries: number[] }>();
  for (const [index, own] of names.entries()) {
    const known = [...new Set(own.map((name) => groupOf.get(name)).filter((group) => group !== undefined))];
    const group = { names: [...own, ...known.flatMap((one) => one.names)], entries: [...known.flatMap((one) => one.entries), index] };
    for (const name of group.names) groupOf.set(name, group);
  }
  return [...new Set(groupOf.values())].filter(({ entries }) => entries.length > 1).map(({ entries }) => ({ by, entries: entries.sort((a, b) => a - b) }));
}
