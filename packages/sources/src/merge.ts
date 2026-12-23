// SPDX-License-Identifier: AGPL-3.0-only

import { type WorkKind, type WorkRecord, nameOf, wordsOf } from "@keraia/kernel/registry";
import type { RegistryName, SourceId } from "@keraia/schema";

/** A work as the search shows it. Nothing here is checked yet: that happens when it is read. */
export interface Candidate {
  /** DOI of the published version, else the arXiv ID, else whatever the registry has. */
  id: SourceId;
  aliases: SourceId[];
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  kind: WorkKind;
  /** In the order of discovery. `rank` counts from 1 within a registry. */
  foundBy: { registry: RegistryName; rank: number }[];
  warnings: ("retracted" | "withdrawn")[];
  /** A hint of Semantic Scholar where a free copy may be. */
  openAccessPdf?: string;
}

const PRIORITY = ["doi:", "arxiv:", "acl:", "dblp:", "openalex:", "s2:"];
const byPriority = (a: SourceId, b: SourceId) => PRIORITY.findIndex((prefix) => a.startsWith(prefix)) - PRIORITY.findIndex((prefix) => b.startsWith(prefix));

/** Joins records of one work, keeping the order in which the works first appear. Deterministic: the order of the input is all that counts. */
export function mergeRecords(records: readonly (WorkRecord & { openAccessPdf?: string })[]): Candidate[] {
  const groups: (typeof records[number])[][] = [];
  const places = new Map<string, number>();
  const ranks = new Map<RegistryName, number>();
  const rankOf = new Map(records.map((record) => { const rank = (ranks.get(record.registry) ?? 0) + 1; ranks.set(record.registry, rank); return [record, rank]; }));
  for (const record of records) {
    const keys = keysOf(record);
    const found = [...new Set(keys.map((key) => places.get(key)).filter((at) => at !== undefined))].sort((a, b) => a - b);
    const at = found[0] ?? groups.push([]) - 1;
    // One record can show that two groups are the same work.
    for (const other of found.slice(1)) {
      groups[at]!.push(...groups[other]!.splice(0));
      for (const [key, place] of places) if (place === other) places.set(key, at);
    }
    groups[at]!.push(record);
    for (const key of keys) if (!places.has(key)) places.set(key, at);
  }
  return groups.filter((group) => group.length > 0).map((group) => describe(group, rankOf));
}

/** Identifiers, and a title of more than two words, with its year and the neighbouring ones, so that a preprint meets its publication. */
function keysOf({ ids, published, preprints, titles, years, authors }: WorkRecord): string[] {
  const [first] = authors;
  const title = wordsOf(titles[0] ?? "");
  const surname = first === undefined ? "" : wordsOf("family" in first ? first.family : first.literal).join("");
  const near = title.length < 3 || surname === "" || years[0] === undefined ? [] : [years[0], years[0] - 1].map((year) => `title ${title.join("")} ${surname} ${year}`);
  return [...new Set([...ids, ...published, ...preprints]), ...near];
}

function describe(group: (WorkRecord & { openAccessPdf?: string })[], rankOf: ReadonlyMap<WorkRecord, number>): Candidate {
  const [first] = group as [WorkRecord];
  const ids = [...new Set(group.flatMap(({ ids, published }) => [...ids, ...published]))].sort(byPriority);
  const best = group.find((record) => record.ids.includes(ids[0]!)) ?? first;
  const pdf = group.find(({ openAccessPdf }) => openAccessPdf !== undefined)?.openAccessPdf;
  const effects = group.flatMap(({ notices }) => notices.map(({ effect }) => effect));
  return {
    id: ids[0]!, aliases: ids, title: best.titles[0] ?? first.titles[0] ?? "", authors: (best.authors.length > 0 ? best : group.find(({ authors }) => authors.length > 0) ?? best).authors.map(nameOf), kind: best.kind,
    ...((best.years[0] ?? first.years[0]) !== undefined && { year: (best.years[0] ?? first.years[0])! }), ...((best.venues[0] ?? first.venues[0]) !== undefined && { venue: (best.venues[0] ?? first.venues[0])! }),
    foundBy: group.map((record) => ({ registry: record.registry, rank: rankOf.get(record)! })), warnings: (["retracted", "withdrawn"] as const).filter((effect) => effects.includes(effect)), ...(pdf !== undefined && { openAccessPdf: pdf }),
  };
}
