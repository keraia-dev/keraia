// SPDX-License-Identifier: AGPL-3.0-only

// D-RETRACT and D-VERSION: what happened to a work after it appeared.

import type { AlgorithmId, CheckReason, Flag, SourceId } from "@keraia/schema";
import { type Comparison, type Derivation, resolveDoi, searchTitle } from "./identity.ts";
import { type Answers, Inquiry, type Lookup } from "./inquiry.ts";
import { compareAuthors } from "./names.ts";
import { compareTitles } from "./title.ts";
import { sameVenue } from "./venues.ts";
import { type ClaimedWork, type Notice, type WorkRecord, arxivIdOf, doiOfSource, sourceIdOf } from "./work.ts";

export const RETRACTION_ALGORITHM: AlgorithmId = "D-RETRACT@1";
export const VERSION_ALGORITHM: AlgorithmId = "D-VERSION@1";

export interface RetractionStatus extends Derivation {
  /** What the registry says about the cited form, reinstated retractions left out. */
  notices: Notice[];
  /** On a pass only: the registry says that a retraction was reversed. */
  reinstated?: true;
}

/**
 * Whether the cited form of a work was retracted or withdrawn. `others` are its other forms: a
 * notice on one of them becomes a flag, because a retracted article does not retract its preprint.
 *
 * Only the registry that holds the publisher's notices, or arXiv for its preprints, can fail a
 * work. OpenAlex knows retractions that never got a notice, but also keeps ones that were
 * reversed, so its lone word makes the result `registries_disagree`. "Clean" takes both. A work
 * without a DOI has no notices anywhere else: OpenAlex is asked for it by the DOI of its preprint,
 * by its own ID, or else by the title in `claim`.
 */
export function deriveRetraction(named: SourceId, others: readonly SourceId[], answers: Answers, claim?: ClaimedWork): RetractionStatus {
  const inquiry = new Inquiry(answers);
  const { article, unread } = articleOf(named, others, inquiry, claim);
  const cited = article ?? named;
  const doi = doiOfSource(cited);
  const flags = new Set<Flag>();
  let notices: Notice[] = [];
  let silence: CheckReason | undefined;
  /** What OpenAlex says about the cited form; `undefined` while it says nothing. */
  let doubted: boolean | undefined;
  const heard = (lookup: Lookup): WorkRecord | undefined => {
    if (lookup.state === "silent") silence ??= lookup.reason;
    return lookup.state === "found" ? lookup.work : undefined;
  };

  if (doi !== undefined) {
    notices = standing(heard(resolveDoi(inquiry, doi))?.notices ?? []);
    const merged = heard(inquiry.doi("openalex", doi));
    // OpenAlex keeps one record for a preprint and its article, and the status is that of the article.
    const isOther = merged !== undefined && merged.ids[0] !== cited;
    if (isOther && isOver(merged.notices)) flags.add("other_version_retracted");
    doubted = !isOther && isOver(merged?.notices ?? []);
  }
  for (const other of new Set([named, ...others].map(doiOfSource).filter((other) => other !== undefined && other !== doi))) {
    if (isOver(standing(heard(resolveDoi(inquiry, other!))?.notices ?? []))) flags.add("other_version_retracted");
    if (doi !== undefined) continue;
    const merged = heard(inquiry.doi("openalex", other!));
    if (merged) doubted ||= isOver(merged.notices);
  }
  if (doi === undefined && doubted === undefined && inquiry.open.length === 0) {
    const own = [named, ...others].find((id) => id.startsWith("openalex:"));
    const answer = own === undefined ? undefined : inquiry.ask({ ask: "openalex", id: own.slice("openalex:".length) });
    const search = own === undefined && claim ? searchTitle(claim, inquiry, "openalex") : undefined;
    const works = answer?.works ?? search?.comparisons.filter(({ fit, authors }) => fit === "match" || (fit === "authors" && authors.status === "mismatch")).map(({ work }) => work) ?? [];
    const unanswered = (answer ?? search)?.silence;
    if (works.length > 0) doubted = works.some(({ notices }) => isOver(notices));
    // One record that was retracted is enough for a doubt. "None was" takes all of them.
    if (works.length > 0 ? !doubted : unanswered !== "ambiguous_match") silence ??= unanswered;
  }
  silence ??= unread;

  // Some journals put a corrected version in the place of a retracted one, and only the title of the notice says so.
  for (const notice of new Set(notices.filter(({ effect }) => effect === "retracted").map((one) => one.doi))) {
    const found = notice === undefined || notice === doi ? undefined : inquiry.doi("crossref", notice);
    if (found?.state === "found" && /replac|republi/i.test(found.work.titles[0] ?? "")) flags.add("replaced");
  }

  const base = { notices, evidence: inquiry.evidence, open: inquiry.open };
  if (inquiry.open.length > 0) return { verdict: "inconclusive", reason: "registry_unavailable", flags: [], ...base };
  const has = (...effects: Notice["effect"][]) => notices.find(({ effect }) => effects.includes(effect));
  if (has("concern", "reinstated")) flags.add("concern");
  if (has("correction")) flags.add("correction");
  const over = has("retracted", "withdrawn");
  const disputed = !over && doubted === true;
  if (disputed && !has("reinstated")) flags.add("concern");
  const reason = over ? (over.effect as "retracted" | "withdrawn") : silence ?? (disputed ? "registries_disagree" : has("unknown") ? "unrecognized_notice" : doubted === undefined ? "no_identifier" : undefined);
  return { verdict: over ? "fail" : reason === undefined ? "pass" : "inconclusive", ...(reason ? { reason } : has("reinstated") && { reinstated: true }), flags: [...flags], ...base };
}

/** An entry that names a journal cites the article there, also where its only identifier is the one of a preprint. `unread`: none was found, and a form that nobody could look up may be it. */
function articleOf(named: SourceId, others: readonly SourceId[], inquiry: Inquiry, claim?: ClaimedWork): { article?: SourceId; unread?: CheckReason } {
  const doi = doiOfSource(named);
  if (doi === undefined || claim?.venue === undefined || claim.kind === "preprint") return {};
  const isThere = ({ venues }: WorkRecord) => venues.some((venue) => sameVenue(claim.venue!, venue));
  const [own, merged] = [resolveDoi(inquiry, doi), inquiry.doi("openalex", doi)];
  if (own.state !== "found" || isThere(own.work)) return {};
  const linked = [own, merged].flatMap((lookup) => (lookup.state === "found" ? [...lookup.work.published, ...lookup.work.ids] : []));
  let unread: CheckReason | undefined;
  for (const id of [...others, ...linked]) {
    const found = id.startsWith("doi:") && id !== named ? resolveDoi(inquiry, id.slice(4)) : undefined;
    if (found?.state === "found" && isThere(found.work) && isForm(own.work, found.work)) return { article: id };
    if (found?.state === "silent") unread ??= found.reason;
  }
  return unread === undefined ? {} : { unread };
}

const isOver = (notices: Notice[]): boolean => notices.some(({ effect }) => effect === "retracted" || effect === "withdrawn");

/** Notices in force: a reinstatement ends the retractions up to its date. */
function standing(notices: Notice[]): Notice[] {
  const reinstated = notices.filter(({ effect }) => effect === "reinstated").map(({ date }) => date ?? "").sort().at(-1);
  return reinstated === undefined ? notices : notices.filter(({ effect, date }) => !(effect === "retracted" || effect === "withdrawn") || (date ?? "") > reinstated);
}

export interface VersionStatus extends Derivation {
  /** The published form of a preprint. */
  resolved?: SourceId;
  /** Its record. */
  published?: WorkRecord;
}

const isArticle = ({ kind, ids }: WorkRecord): boolean => (kind === "article" || kind === "conference") && !ids.some((id) => id.startsWith("arxiv:"));

/** Journals change titles, but the people stay. */
const isForm = (preprint: WorkRecord, article: WorkRecord): boolean => !["different", "unknown"].includes(compareTitles(preprint.titles[0], article.titles).status)
  || !["different", "unknown"].includes(compareAuthors(preprint.authors, false, article.authors, article.authorsComplete).status);

/**
 * Whether a cited preprint has been published, or has a newer version than the one cited. A flag
 * for the reader and never an error of the entry, so `fail` here does not fail the entry.
 * `works` are the records of the work that D-ID found.
 */
export function deriveVersion(claim: ClaimedWork, works: readonly WorkRecord[], answers: Answers): VersionStatus {
  const inquiry = new Inquiry(answers);
  // Next to the DOI of the article, the ID of the preprint is a service to the reader.
  const isCitedAsArticle = claim.kind !== "preprint" || works.some((work) => isArticle(work) && claim.dois.some((doi) => work.ids.includes(sourceIdOf(doi))));
  if (isCitedAsArticle) return { verdict: "pass", flags: [], evidence: [], open: [] };
  let silence: CheckReason | undefined;
  const heard = (lookup: Lookup): WorkRecord[] => {
    if (lookup.state === "silent") silence ??= lookup.reason;
    return lookup.state === "found" ? [lookup.work] : [];
  };
  const records = [...works];
  for (const doi of new Set([...claim.dois, ...works.flatMap(({ ids }) => ids).map(doiOfSource).filter((doi) => doi !== undefined)])) {
    if (arxivIdOf(doi) !== undefined) records.push(...heard(resolveDoi(inquiry, doi)), ...heard(inquiry.doi("openalex", doi)));
  }
  // DBLP files a paper and its preprint as two records with one title.
  const twins = searchTitle(claim, inquiry, "dblp");
  silence ??= twins.silence === "no_identifier" ? undefined : twins.silence;
  const isLater = ({ authors, work }: Comparison) => ["same", "incomplete"].includes(authors.status) && claim.year !== undefined && (work.years[0] ?? 0) > claim.year;
  records.push(...twins.comparisons.filter((one) => one.title.status === "same" && (one.fit === "match" || (one.fit === "year" && isLater(one)))).map(({ work }) => work));

  const [own, merged] = [records.filter(({ registry }) => registry !== "openalex"), records.filter(({ registry }) => registry === "openalex")];
  const forms = own.filter(isArticle).map((work) => ({ id: work.ids[0]!, work }));
  // Authors type the DOI of the published version into arXiv themselves, and some mistype it. OpenAlex may have joined the wrong records.
  for (const id of new Set([...own, ...merged].flatMap((work) => (isArticle(work) ? work.ids.slice(0, 1) : work.published)))) {
    const doi = doiOfSource(id);
    const found = doi === undefined ? merged.filter(({ ids }) => ids.includes(id)) : heard(resolveDoi(inquiry, doi));
    forms.push(...found.filter((work) => own.some((preprint) => !isArticle(preprint) && isForm(preprint, work))).map((work) => ({ id, work })));
  }

  const base = { evidence: inquiry.evidence, open: inquiry.open };
  if (inquiry.open.length > 0) return { verdict: "inconclusive", reason: "registry_unavailable", flags: [], ...base };
  const published = forms.find(({ id }) => id.startsWith("doi:")) ?? forms[0];
  if (published) return { verdict: "fail", reason: "published_version", flags: ["published_version"], resolved: published.id, published: published.work, ...base };
  const latest = Math.max(0, ...records.map((work) => work.latest ?? 0));
  if (claim.arxivVersion !== undefined && latest > claim.arxivVersion) return { verdict: "fail", reason: "newer_version", flags: ["newer_version"], ...base };
  return silence ? { verdict: "inconclusive", reason: silence, flags: [], ...base } : { verdict: "pass", flags: [], ...base };
}
