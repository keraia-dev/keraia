// SPDX-License-Identifier: AGPL-3.0-only

// Which source a candidate is: its canonical ID, its other forms and the CSL-JSON it is cited by.

import type { RegistryResponse, Source, SourceId } from "@keraia/schema";
import { type Identity, compareWork, deriveIdentity, searchTitle, trusting } from "./identity.ts";
import { type Answers, Inquiry } from "./inquiry.ts";
import type { Person } from "./names.ts";
import type { Question } from "./questions.ts";
import { type RetractionStatus, type VersionStatus, deriveRetraction, deriveVersion } from "./status.ts";
import { type ClaimedWork, type CslItem, type WorkKind, type WorkRecord, claimedWork, doiOfSource, sourceIdOf } from "./work.ts";

/** D-ID, D-RETRACT and D-VERSION of a source, for `check.recorded`. */
export interface SourceChecks { identity: Identity; retraction: RetractionStatus; version: VersionStatus; open: Question[] }

/** For a work that no registry knows, the checks are those of the candidate. */
export interface SourceDescription extends SourceChecks {
  /** DOI of the published version, else the arXiv ID, else the ID of a registry. Absent if no registry knows the work. */
  id?: SourceId;
  /** Every other ID. */
  aliases: SourceId[];
  versions: NonNullable<Source["versions"]>;
  csl?: CslItem;
  cslOrigin?: "doi-negotiation" | "registry";
  /** Records of the work, for whoever looks for its text. */
  works: WorkRecord[];
  /** Everything the description was derived from. */
  responses: RegistryResponse[];
}

const PRIORITY = ["doi:", "arxiv:", "acl:", "dblp:", "openalex:"];
const byPriority = (a: SourceId, b: SourceId): number => PRIORITY.findIndex((prefix) => a.startsWith(prefix)) - PRIORITY.findIndex((prefix) => b.startsWith(prefix));

/** `candidate` is what is known so far: a record of a search, an entry of the user's library, or no more than an identifier. */
export function deriveSource(candidate: CslItem, answers: Answers): SourceDescription {
  const claim = claimedWork(candidate);
  const unknown: RetractionStatus = { verdict: "inconclusive", reason: "no_identifier", flags: [], notices: [], evidence: [], open: [] };
  const found = deriveIdentity(claim, answers);
  const nothing = { aliases: [], versions: { preprints: [] }, retraction: unknown, version: unknown, works: [], responses: found.evidence, open: found.open };
  if (found.verdict !== "pass") return { ...nothing, identity: found };

  const link = deriveVersion({ ...claim, kind: "preprint" }, found.works, answers);
  // A paper that is not a preprint has no other published form, whatever shares its title.
  const isPreprint = found.works.every(({ kind }) => kind === "preprint" || kind === "other");
  const ids = new Set([...found.works.flatMap((work) => [...work.ids, ...work.preprints]), ...claim.dois.map(sourceIdOf), ...(isPreprint && link.resolved ? [link.resolved] : [])]);
  const published = isPreprint ? link.resolved : [...ids].filter((id) => !id.startsWith("arxiv:")).sort(byPriority)[0];
  const id = published ?? [...ids].sort(byPriority)[0]!;
  const aliases = [...ids].filter((other) => other !== id).sort(byPriority);

  const inquiry = new Inquiry(answers);
  const doi = doiOfSource(id);
  const negotiated = doi === undefined ? undefined : inquiry.ask({ ask: "csl", doi });
  const works = [...found.works, ...(link.published ? [link.published] : [])];
  const csl = negotiated?.csl ?? cslOf(works.find((work) => work.ids.includes(id)) ?? found.works[0]!);
  const checks = deriveSourceChecks({ id, aliases, csl }, answers);
  const parts = [found, link, inquiry, checks.identity, checks.retraction, checks.version];
  return {
    ...checks, id, aliases, versions: { ...(published !== undefined && { published }), preprints: [...ids].filter((one) => one.startsWith("arxiv:")) }, csl, cslOrigin: negotiated?.csl ? "doi-negotiation" : "registry",
    works: [...new Set([...works, ...checks.identity.works])], responses: [...new Set(parts.flatMap(({ evidence }) => evidence))], open: parts.flatMap(({ open }) => open),
  };
}

/** What `verify` repeats for a registered source, from the responses recorded with its checks. */
export function deriveSourceChecks({ id, aliases, csl }: { id: SourceId; aliases: readonly SourceId[]; csl: CslItem }, answers: Answers): SourceChecks {
  const claim = claimedWork(csl);
  const identity = confirm(deriveIdentity(claim, answers), claim, answers);
  const retraction = deriveRetraction(id, aliases, answers, claim);
  const version = deriveVersion(claim, identity.works, answers);
  return { identity, retraction, version, open: [identity, retraction, version].flatMap(({ open }) => open) };
}

/** Registries that hand on what the publisher deposited: together they are one witness. */
const DEPOSITED: ReadonlySet<string> = new Set(["doi.org", "crossref", "datacite", "arxiv"]);
const witness = ({ registry }: WorkRecord): string => (DEPOSITED.has(registry) ? "deposited" : registry);

/**
 * The metadata of a source come from a registry themselves, so agreeing with that registry shows
 * nothing. A pass takes a record of a second one: OpenAlex by DOI, or DBLP by title.
 */
function confirm(identity: Identity, claim: ClaimedWork, answers: Answers): Identity {
  if (identity.verdict !== "pass") return identity;
  const inquiry = new Inquiry(answers);
  const witnesses = new Set(identity.works.map(witness));
  const comparisons = [...identity.comparisons];
  let silence: Identity["reason"];
  const look = (search: () => { comparisons: Identity["comparisons"]; silence?: Identity["reason"] }) => {
    if (witnesses.size > 1 || inquiry.open.length > 0) return;
    const { comparisons: more, silence: unanswered } = search();
    comparisons.push(...more);
    for (const { work, fit } of more) if (fit === "match") witnesses.add(witness(work));
    if (unanswered !== "ambiguous_match") silence ??= unanswered;
  };
  look(() => {
    const lookups = claim.dois.map((doi) => inquiry.doi("openalex", doi));
    const silent = lookups.find((lookup) => lookup.state === "silent");
    return { comparisons: lookups.flatMap((lookup) => (lookup.state === "found" ? [trusting(compareWork(claim, lookup.work))] : [])), ...(silent && { silence: silent.reason }) };
  });
  look(() => searchTitle(claim, inquiry, "dblp"));
  if (claim.dois.length === 0) look(() => searchTitle(claim, inquiry, "openalex"));
  const result = { ...identity, comparisons, evidence: [...new Set([...identity.evidence, ...inquiry.evidence])], open: [...identity.open, ...inquiry.open] };
  if (witnesses.size > 1) return result;
  const { resolved: _, ...rest } = result;
  return { ...rest, verdict: "inconclusive", reason: inquiry.open.length > 0 ? "registry_unavailable" : silence ?? "no_independent_record", flags: [] };
}

const CSL_TYPE_OF: Readonly<Record<WorkKind, string>> = { article: "article-journal", conference: "paper-conference", preprint: "article", book: "book", chapter: "chapter", thesis: "thesis", report: "report", other: "document" };

/** CSL-JSON of a registry's record, for works without a DOI. */
export function cslOf({ kind, titles, authors, editors, years, venues, ids }: WorkRecord): CslItem {
  const doi = ids.find((id) => id.startsWith("doi:"))?.slice(4);
  const people = (list: Person[]) => list.map((person) => ({ ...person }));
  return {
    type: CSL_TYPE_OF[kind], ...(titles[0] !== undefined && { title: titles[0] }), ...(authors.length > 0 && { author: people(authors) }), ...(editors.length > 0 && { editor: people(editors) }),
    ...(years[0] !== undefined && { issued: { "date-parts": [[years[0]]] } }), ...(venues[0] !== undefined && { "container-title": venues[0] }), ...(doi !== undefined && { DOI: doi }),
  };
}
