// SPDX-License-Identifier: AGPL-3.0-only

// D-ID: does this work exist, and is it the one the entry describes? The rules in short:
//
// - An identifier has to exist and to belong to the work with this title, these authors, this year.
// - Without an identifier the title is looked up. One record that agrees is enough to pass.
// - A disagreement fails only after the other registries had their say: records contain mistakes
//   too, and one that agrees with the entry outweighs those that do not.
// - `not_found` needs a "no" from every registry that would know such a work. For kinds of works
//   that the registries often miss there is no such set, and the result is `inconclusive`.
// - Silence, for whatever reason, never leads to `fail`.

import type { AlgorithmId, CheckReason, Flag, RegistryResponse, SourceId, Verdict } from "@keraia/schema";
import { type Answers, Inquiry, type Lookup } from "./inquiry.ts";
import { type AuthorComparison, compareAuthors } from "./names.ts";
import type { Question, TitleRegistry } from "./questions.ts";
import { isClone } from "./records.ts";
import { type TitleComparison, bareTitle, compareTitles, isEnglish, noticeInTitle, sharesWords, titleWithoutNotice } from "./title.ts";
import { fold, wordsOf } from "./text.ts";
import { isIndexedByDblp, isJournal, sameVenue } from "./venues.ts";
import { type ClaimedWork, type WorkRecord, arxivIdOf, isShortDoi, sourceIdOf } from "./work.ts";

export const IDENTITY_ALGORITHM: AlgorithmId = "D-ID@1";

/** What every derivation from registry answers returns. While `open` is not empty, the verdict is provisional. */
export interface Derivation {
  verdict: Verdict;
  /** Absent for a pass. */
  reason?: CheckReason;
  flags: Flag[];
  /** The responses the verdict was derived from: with them alone the same code derives it again. */
  evidence: RegistryResponse[];
  /** Questions whose answers can still change the result. */
  open: Question[];
}

/** An entry and one record, field by field. */
export interface Comparison {
  work: WorkRecord;
  title: TitleComparison;
  authors: AuthorComparison;
  /** `near`: one year apart, or between two years of the record. */
  year: "same" | "near" | "far" | "unknown";
  venue: "same" | "different" | "unknown";
  /** `match`, or the field that keeps the record from being this work. */
  fit: "match" | "unconfirmed" | "authors" | "year" | "title" | "other";
}

export interface Identity extends Derivation {
  resolved?: SourceId;
  /** The DOIs that the entry states: short ones in full, and of an address what doi.org knows. */
  stated: string[];
  /** Every record that was compared; those that fit come first. */
  comparisons: Comparison[];
  /** Records of the work itself, from any registry. */
  works: WorkRecord[];
  /** For a failed entry: the record of the work that was probably meant. */
  suggestion?: WorkRecord;
}

export function compareWork(claim: ClaimedWork, work: WorkRecord): Comparison {
  const title = compareTitles(claim.title, work.titles);
  // Books are cited by their editors, and registries file editors as authors or the other way round.
  const lists = [work.authors, ...(work.editors.length > 0 ? [work.editors] : [])];
  const claimed = claim.authors.length > 0 ? claim.authors : claim.editors;
  const authors = lists.map((list) => compareAuthors(claimed, claim.truncated, list, work.authorsComplete)).sort((a, b) => AUTHOR_RANK[a.status] - AUTHOR_RANK[b.status])[0]!;
  const year = compareYear(claim, work);
  const venue = claim.venue === undefined || work.venues.length === 0 ? "unknown" : work.venues.some((venue) => sameVenue(claim.venue!, venue)) ? "same" : "different";
  const agree = authors.status === "same" || authors.status === "incomplete";
  const claimsNothing = claim.title === undefined && claimed.length === 0;
  // `ARTICLE WITHDRAWN` is all that is left of some works.
  const isEmptied = title.status === "unknown" && work.titles.map(noticeInTitle).some((effect) => effect === "retracted" || effect === "withdrawn");
  // A review of a book bears the title of the book.
  const isReview = claim.kind === "book" && (work.kind === "article" || work.kind === "conference");
  const fit = title.status === "different" || isReview || (claim.text !== undefined && claimsNothing && !isNamed(claim.text, work)) ? "other"
    : title.status === "close" ? (!agree ? "other" : title.isUnclear ? "unconfirmed" : "title")
    : title.status === "unknown" && !agree && !claimsNothing && !isEmptied ? "other"
    : authors.status === "mismatch" || authors.status === "different" ? "authors"
    : year === "far" ? "year"
    // Figures and issues have DOIs too, and records without a title.
    : agree && (title.status !== "unknown" || claim.title === undefined || isEmptied) ? "match" : "unconfirmed";
  return { work, title, authors, year, venue, fit };
}

const names = (text: string, words: string): boolean => ` ${wordsOf(text).join(" ")} `.includes(` ${wordsOf(titleWithoutNotice(words)).join(" ")} `);
/** Whether a text that nobody could take apart names the title or the first author of a work. */
const isNamed = (text: string, { titles, authors: [first] }: WorkRecord): boolean => [...titles, ...(first ? ["literal" in first ? first.literal : first.family] : [])].some((name) => names(text, name));

/** Where no program finds the title in a printed reference, the record of its identifier says what to look for. */
function withTitle(claim: ClaimedWork, works: readonly WorkRecord[]): ClaimedWork {
  if (claim.title !== undefined || claim.text === undefined) return claim;
  const title = works.flatMap(({ titles }) => titles).find((one) => wordsOf(one).length > 2 && names(claim.text!, one));
  return title === undefined ? claim : { ...claim, title };
}

const AUTHOR_RANK = { same: 0, incomplete: 1, unconfirmed: 2, mismatch: 3, different: 4, unknown: 5 };

/** Elsevier, IEEE and AIMS put the year in which an article came out online into its DOI. The issue can be years later. */
const ONLINE_SINCE = /^doi:.*\.(20\d\d)(?:\d{3}|\.\d\d\.\d{3}|\.\d{6,7})$/;

function compareYear({ year, kind, isForthcoming }: ClaimedWork, { ids, years, kind: registered }: WorkRecord): Comparison["year"] {
  if (year === undefined || years.length === 0) return "unknown";
  if (years.includes(year)) return "same";
  const since = isForthcoming ? 0 : Number(ids.map((id) => ONLINE_SINCE.exec(id)?.[1]).find((found) => found !== undefined) ?? years[0]);
  if (years.some((one) => Math.abs(one - year) === 1) || (year > years[0]! && year < years.at(-1)!) || (year >= since && year < years[0]!)) return "near";
  // Registries date a book by the printing or the electronic edition they were given, and a preprint often by its first version alone.
  return kind === "book" || registered === "book" || (kind === "preprint" && registered === "preprint" && year > years[0]!) ? "near" : "far";
}

/** Flags of a pass: what is not quite as registered, in the best record of the work. */
function flagsOf(claim: ClaimedWork, best: Comparison, all: Comparison[]): Flag[] {
  const flags: Flag[] = [];
  if (claim.title === undefined) flags.push("title_missing");
  if (claim.title !== undefined && best.title.status !== "same") flags.push("title_variant");
  if ((best.year === "near" && !all.some(({ year }) => year === "same")) || all.some(({ year }) => year === "far")) flags.push("year_differs");
  if (["incomplete", "unconfirmed", "unknown"].includes(best.authors.status) && !all.some(({ authors }) => authors.status === "same")) flags.push("authors_incomplete");
  if (best.authors.renamed.length > 0 || all.some(({ authors }) => authors.status === "mismatch" || authors.status === "different")) flags.push("author_names_differ");
  if (best.venue === "different" && !all.some(({ venue }) => venue === "same")) flags.push("venue_differs");
  return flags;
}

export function deriveIdentity(claim: ClaimedWork, answers: Answers): Identity {
  const inquiry = new Inquiry(answers);
  const dois = identifiersOf(claim, inquiry);
  const result = dois === undefined ? { outcome: PENDING, comparisons: [] } : dois.length > 0 ? identifyById(claim, dois, inquiry) : identifyByTitle(claim, inquiry);
  const comparisons = result.comparisons.toSorted((a, b) => Number(b.fit === "match") - Number(a.fit === "match"));
  return {
    // Whatever was concluded so far may change with the answers that are still missing.
    ...(inquiry.open.length > 0 ? { verdict: "inconclusive" as const, reason: "registry_unavailable" as const, flags: [] } : result.outcome),
    ...(inquiry.open.length === 0 && result.outcome.verdict === "pass" && result.resolved !== undefined && { resolved: result.resolved }),
    ...(result.outcome.verdict !== "pass" && result.suggestion && { suggestion: result.suggestion }),
    stated: dois ?? [], comparisons, works: comparisons.filter(({ fit }) => fit === "match").map(({ work }) => work), evidence: inquiry.evidence, open: inquiry.open,
  };
}

interface Finding {
  outcome: { verdict: Verdict; reason?: CheckReason; flags: Flag[] };
  resolved?: SourceId;
  comparisons: Comparison[];
  suggestion?: WorkRecord;
}

const fail = (reason: CheckReason) => ({ verdict: "fail" as const, reason, flags: [] });
const unsure = (reason: CheckReason) => ({ verdict: "inconclusive" as const, reason, flags: [] });
const PENDING = unsure("registry_unavailable");

// ---- by identifier ----

/** The DOI that another name at doi.org stands for: a short one, or one from before a journal moved to another publisher. */
function aliasOf(inquiry: Inquiry, name: string): string | Exclude<Lookup, { state: "found" }> {
  const answer = inquiry.ask({ ask: "alias", doi: name });
  if (!answer) return { state: "open" };
  return answer.silence !== undefined ? { state: "silent", reason: answer.silence } : answer.names[0] ?? { state: "absent" };
}
const fullDoi = (inquiry: Inquiry, doi: string): ReturnType<typeof aliasOf> => (isShortDoi(doi) ? aliasOf(inquiry, doi) : doi);

/** The record of a DOI from the agency that registered it. Absent only if the agency's directory says so. */
export function resolveDoi(inquiry: Inquiry, stated: string, hasMoved = false): Lookup {
  const doi = fullDoi(inquiry, stated);
  if (typeof doi !== "string") return doi;
  const arxiv = arxivIdOf(doi);
  if (arxiv !== undefined) {
    const datacite = inquiry.doi("datacite", doi);
    if (datacite.state === "found" || datacite.state === "open") return datacite;
    // A preprint of today has no DOI yet, and DataCite is often overloaded: arXiv itself decides.
    return inquiry.history(arxiv);
  }
  const agency = inquiry.agency(doi);
  if (agency.state === "open") return agency;
  if (agency.state === "known" && agency.agency === null) return { state: "absent" };
  const registries = agency.state === "silent" ? (["crossref", "datacite"] as const) : agency.agency === "Crossref" ? (["crossref"] as const) : agency.agency === "DataCite" ? (["datacite"] as const) : [];
  for (const registry of registries) {
    const found = inquiry.doi(registry, doi);
    if (found.state !== "absent") return found;
  }
  // The agencies list a work under its present DOI alone.
  const present = registries.length === 1 && !hasMoved ? aliasOf(inquiry, doi) : undefined;
  if (typeof present === "string") return resolveDoi(inquiry, present, true);
  if (present?.state === "open") return present;
  // The DOI exists, but its agency is another one (mEDRA, JaLC, …) or has no record to show.
  const csl = agency.state === "known" ? inquiry.ask({ ask: "csl", doi }) : undefined;
  if (agency.state === "known" && !csl) return { state: "open" };
  return csl?.works[0] ? { state: "found", work: csl.works[0] } : { state: "silent", reason: agency.state === "silent" ? agency.reason : csl?.silence ?? "no_independent_record" };
}

/** The identifiers that have to belong to the work; `undefined` while that is not known. */
function identifiersOf(claim: ClaimedWork, inquiry: Inquiry): string[] | undefined {
  const agencies = new Map(claim.links.flat().map((doi) => [doi, inquiry.agency(doi)]));
  // Where doi.org is silent, the address counts as it stands, and stays unverified.
  const linked = claim.links.map((readings) => readings.find((doi) => { const found = agencies.get(doi)!; return found.state !== "known" || found.agency !== null; }));
  const own = claim.dois.map((doi) => { const full = fullDoi(inquiry, doi); return typeof full === "string" ? full : doi; });
  const stated = [...new Set([...own, ...linked.filter((doi) => doi !== undefined)])];
  // An identifier that a note only mentions counts if there is no other one and it fits.
  const fitting = stated.length > 0 ? [] : claim.mentions.filter((doi) => { const found = resolveDoi(inquiry, doi); return found.state === "found" && trusting(compareWork(claim, found.work)).fit === "match"; });
  return inquiry.open.length > 0 ? undefined : [...stated, ...fitting];
}

function identifyById(entry: ClaimedWork, dois: string[], inquiry: Inquiry): Finding {
  const lookups = dois.map((doi) => ({ doi, found: resolveDoi(inquiry, doi) }));
  const claim = withTitle(entry, lookups.flatMap(({ found }) => (found.state === "found" ? [found.work] : [])));
  const known = lookups.flatMap(({ found }) => (found.state === "found" ? [trusting(compareWork(claim, found.work))] : []));
  // Under a former DOI there is a record with the present one.
  const [id, first] = [sourceIdOf(dois[0]!), lookups[0]!.found];
  const resolved = first.state !== "found" || first.work.ids.includes(id) ? id : first.work.ids[0]!;
  // The DOI of a volume says nothing about the paper in it, and that of a chapter nothing about the book.
  const isVolume = ({ fit, work }: Comparison) => fit === "other" && (isOneTitle(claim.venue, work.titles) || (claim.kind === "book" && isOneTitle(claim.title, work.venues)));
  const comparisons = known.filter((one) => !isVolume(one));
  if (lookups.some(({ found }) => found.state === "open")) return { outcome: PENDING, comparisons };
  if (known.length === lookups.length && comparisons.length === 0) {
    const found = identifyByTitle(claim, inquiry);
    return { ...found, comparisons: [...found.comparisons, ...known] };
  }

  const absent = lookups.filter(({ found }) => found.state === "absent").map(({ doi }) => sourceIdOf(doi));
  const matched = comparisons.filter(({ fit }) => fit === "match");
  const others = comparisons.filter((comparison) => comparison.fit !== "match" && !matched.some(({ work }) => isLinked(work, comparison.work))).map((comparison) => earlierVersion(claim, comparison, inquiry));
  const silent = [...lookups.map(({ found }) => found), ...others].find((one) => "state" in one && one.state === "silent") as { reason: CheckReason } | undefined;
  const all = [...matched, ...others.filter((one): one is Comparison => "fit" in one)];
  const disagreements = all.filter((one) => one.fit !== "match" && !all.some(({ fit, work }) => fit === "match" && isOneWork(work, one.work)));
  // Without a title only the records can show that two identifiers are those of one work.
  const isSplit = claim.title === undefined && matched.some(({ work }) => !isLinked(work, matched[0]!.work) && !isOneTitle(work.titles[0], matched[0]!.work.titles));
  const doubt = silent?.reason ?? (isSplit ? "ambiguous_match" : undefined);
  if (absent.length === 0 && disagreements.length === 0) {
    if (doubt) return { outcome: unsure(doubt), comparisons };
    return { outcome: { verdict: "pass", flags: flagsOf(claim, all[0] ?? comparisons[0]!, all) }, resolved, comparisons: all };
  }

  // Something is wrong with an identifier. Another registry may know better, or know what was meant.
  const searches = EVERYWHERE.map((registry) => searchTitle(claim, inquiry, registry));
  const silence = searches.find((search) => search.silence !== undefined)?.silence;
  const elsewhere = searches.flatMap((search) => search.comparisons);
  const found = elsewhere.filter(({ fit }) => fit === "match");
  const seen = { comparisons: [...all, ...elsewhere], ...(found.length > 0 && { suggestion: bestOf(claim, found).work }) };
  if (absent.length > 0) {
    // doi.org denies it, and a registry has a record under it.
    const isKnown = seen.comparisons.some(({ work }) => work.ids.some((id) => absent.includes(id)));
    return { outcome: isKnown ? unsure("registries_disagree") : fail("identifier_not_found"), ...seen };
  }
  // Every identifier has to hold: one that is wrong fails the entry, and one doubt leaves it open.
  const judged = disagreements.map((disagreement) => judge(claim, disagreement, { found, silence, seen }, inquiry));
  const worst = judged.find(({ outcome }) => outcome.verdict === "fail") ?? judged.find(({ outcome }) => outcome.verdict === "inconclusive") ?? (doubt ? { outcome: unsure(doubt), ...seen } : judged[0]!);
  if (worst.outcome.verdict !== "pass") return worst;
  return { ...worst, outcome: { verdict: "pass", flags: [...new Set(judged.flatMap(({ outcome }) => outcome.flags))] }, resolved };
}

/** What follows from the record of an identifier that does not fit the entry. `found` are the records that do, wherever the title led to one, and `silence` is that of whoever was asked. */
function judge(claim: ClaimedWork, disagreement: Comparison, { found, silence, seen }: { found: Comparison[]; silence: CheckReason | undefined; seen: Omit<Finding, "outcome"> }, inquiry: Inquiry): Finding {
  // The cited work is registered apart from the one under this DOI: `Part I` and `Part II`, or two works with one title.
  // Two arXiv IDs are two works, and so are two DOIs, unless one of them is that of a preprint. DBLP does not always know
  // the DOI, so there the place and the year have to tell the two works apart.
  const isNamesake = disagreement.fit === "authors" && disagreement.authors.status === "different";
  const has = ({ ids }: WorkRecord, kind: "doi:" | "arxiv:") => ids.some((id) => id.startsWith(kind));
  const areBothOnArxiv = has(disagreement.work, "arxiv:") && found.some(({ work }) => has(work, "arxiv:"));
  const isApart = ({ work }: Comparison) => !isLinked(work, disagreement.work) && (has(work, "doi:") || (areBothOnArxiv && has(work, "arxiv:")) || (isNamesake && !isSamePlace(work, disagreement.work)));
  const isSibling = found.length > 0 && found.every(isApart) && (isNamesake || (disagreement.fit === "title" && (areBothOnArxiv || disagreement.work.kind !== "preprint")));
  if (disagreement.fit !== "other" && !isSibling) {
    // A deposit with a wrong year or author is still one of this work. One with another title may be that of another paper of these people.
    if (found.some(({ work }) => disagreement.title.status !== "close" || isLinked(work, disagreement.work))) return { outcome: { verdict: "pass", flags: flagsOf(claim, bestOf(claim, found), [...found, disagreement]) }, ...seen };
    const renamed = underFirstTitle(claim, disagreement, inquiry);
    if (renamed) return { outcome: renamed, ...seen, suggestion: disagreement.work };
    if (silence) return { outcome: unsure(silence), ...seen, suggestion: disagreement.work };
    if (found.length > 0 || disagreement.fit === "unconfirmed") return { outcome: unsure("ambiguous_match"), ...seen };
    return { outcome: convict(disagreement, seen.comparisons), ...seen, suggestion: disagreement.work };
  }
  // The same people in the same year under another title: a translated title, a preprint renamed for
  // publication, or another paper of theirs. A separate record of the claimed title tells the last
  // case from the first, but not from the second.
  const samePeople = ["same", "incomplete"].includes(disagreement.authors.status) && disagreement.year !== "far" && claim.authors.length > 0;
  const isSeparate = found.some(({ work }) => !isLinked(work, disagreement.work)) && !(disagreement.work.kind === "preprint" && disagreement.work.titles.some((title) => sharesWords(wordsOf(claim.title ?? ""), wordsOf(title))));
  if (!isSibling && samePeople && !isSeparate) return { outcome: unsure(silence ?? "ambiguous_match"), comparisons: seen.comparisons };
  return { outcome: fail("identifier_conflict"), ...seen };
}

/** An identifier and the title agree, and the entry or the record names no authors: nothing speaks against it. */
export const trusting = (comparison: Comparison): Comparison => (comparison.fit === "unconfirmed" && comparison.authors.status === "unknown" ? { ...comparison, fit: "match" } : comparison);

const REASONS = { authors: "author_mismatch", year: "year_mismatch", title: "title_mismatch" } as const satisfies Partial<Record<Comparison["fit"], CheckReason>>;

/** The right people in another order. Publishers mix up lists, too, and OpenAlex copies them, so only DBLP together with another registry that has the same order shows that the entry is wrong. DBLP itself copies arXiv. */
const isReordered = ({ fit, authors }: Comparison): boolean => fit === "authors" && authors.reordered && authors.extra.length + authors.omitted.length === 0;
function convict(one: Comparison, seen: Comparison[]): Finding["outcome"] {
  const lists = seen.filter(isReordered).map(({ work }) => work);
  const isAgreed = lists.some((a) => a.registry === "dblp" && lists.some((b) => b.registry !== "dblp" && !b.ids.some((id) => id.startsWith("arxiv:")) && compareAuthors(a.authors, false, b.authors, true).status === "same"));
  return isReordered(one) && !isAgreed ? unsure("ambiguous_match") : fail(REASONS[one.fit as keyof typeof REASONS]);
}

/** The title of a preprint or the list of its authors may have been changed since the entry was written. */
function earlierVersion(claim: ClaimedWork, comparison: Comparison, inquiry: Inquiry): Comparison | Lookup {
  const { work, fit, authors: { status } } = comparison;
  const arxiv = work.ids.find((id) => id.startsWith("arxiv:"));
  if (!arxiv || !(fit === "authors" || (["title", "other"].includes(fit) && ["same", "incomplete"].includes(status)))) return comparison;
  const answer = inquiry.ask({ ask: "arxiv", id: arxiv.slice(6), version: claim.arxivVersion ?? 1 });
  if (!answer) return { state: "open" };
  if (answer.silence !== undefined) return { state: "silent", reason: answer.silence };
  const isIt = answer.works.some((earlier) => compareWork(claim, { ...earlier, years: work.years }).fit === "match");
  return isIt ? { ...comparison, fit: "match" } : comparison;
}

/** People cite an article under the title that its preprint had. arXiv has that title, and often the DOI of the article. */
function underFirstTitle(claim: ClaimedWork, article: Comparison, inquiry: Inquiry): Finding["outcome"] | undefined {
  if (article.fit !== "title") return undefined;
  const { comparisons, silence } = searchTitle(claim, inquiry, "arxiv");
  const preprint = comparisons.find(({ fit }) => fit === "match" || fit === "year");
  if (preprint && isLinked(preprint.work, article.work)) return { verdict: "pass", flags: flagsOf(claim, article, [article]) };
  return preprint || silence ? unsure(silence ?? "ambiguous_match") : undefined;
}

/** Whether a registry says that two records are forms of one work. */
function isLinked(a: WorkRecord, b: WorkRecord): boolean {
  const ids = (work: WorkRecord) => [...work.ids, ...work.published, ...work.preprints];
  return ids(a).some((id) => ids(b).includes(id));
}

const isOneTitle = (title: string | undefined, titles: readonly string[]): boolean => ["same", "variant"].includes(compareTitles(title, titles).status);
/** Whether two records have one title and the same people, like the last version of a preprint and the article. */
const isOneWork = (a: WorkRecord, b: WorkRecord): boolean => isOneTitle(a.titles[0], b.titles) && compareAuthors(a.authors, false, b.authors, b.authorsComplete).status === "same";
const isSamePlace = (a: WorkRecord, b: WorkRecord): boolean => a.years.some((year) => b.years.includes(year)) && a.venues.some((venue) => b.venues.some((other) => sameVenue(venue, other)));

// ---- by title ----

/** `silence`: the registry did not answer, or had too many hits to see them all. */
interface Search { comparisons: Comparison[]; silence?: CheckReason }

/** OpenAlex gives its search for titles away, and Crossref takes many seconds for one, so it comes last. */
const EVERYWHERE = ["dblp", "openalex", "crossref"] as const;

const unique = (comparisons: Comparison[]): Comparison[] => [...new Map(comparisons.map((comparison) => [`${comparison.work.registry} ${comparison.work.ids.join(" ")}`, comparison])).values()];
const isShort = ({ title }: ClaimedWork): boolean => wordsOf(title ?? "").length < 3;
const surnameOf = ({ authors: [first] }: ClaimedWork): string | undefined => (first && "family" in first ? wordsOf(first.family).at(-1) : undefined);
const hasApostrophe = ({ authors: [first] }: ClaimedWork): boolean => first !== undefined && "family" in first && /['’‘ʼ`´]/.test(first.family);

/** DBLP and Crossref get the bare words. The others take `0.3`, `Mercury's` or `CeCoIn5` apart in ways of their own, so they get the words as they are written. */
function wordsFor(registry: TitleRegistry, claim: ClaimedWork): string[] {
  const title = bareTitle(claim.title ?? "");
  return registry === "dblp" || registry === "crossref" ? wordsOf(title) : title.replace(/["\\]/g, " ").split(/\s+/).filter((word) => wordsOf(word).length > 0);
}

/** `isCut`: there are more hits than the registry sent, and none of these is the work. */
function askTitle(claim: ClaimedWork, inquiry: Inquiry, question: Question & { ask: "title" }): Search & { isCut: boolean } {
  const answer = inquiry.ask(question);
  let silence = answer?.silence;
  const works = (answer?.works ?? []).filter((work) => !isClone(work)).flatMap((work) => {
    if (question.registry !== "openalex") return [work];
    // The free search of OpenAlex only names works. What it knows about them is in their own records.
    if (compareTitles(claim.title, work.titles).status === "different") return [];
    const record = inquiry.ask({ ask: "openalex", id: work.ids.at(-1)!.slice("openalex:".length) });
    silence ??= record?.silence;
    return record?.works ?? [];
  });
  // Under a title of one or two words (`Editorial`) there is always something by a namesake, so the place has to agree as well.
  const isVague = isShort(claim) && !["book", "thesis", "report"].includes(claim.kind);
  const comparisons = works.map((work) => compareWork(claim, work)).map((one): Comparison => (isVague && one.fit === "match" && one.venue !== "same" ? { ...one, fit: "unconfirmed" } : one))
    // Dictionaries have entries under the titles of famous papers, without authors and from another year.
    .filter(({ fit, authors }) => fit !== "other" && !(fit === "year" && authors.status === "unknown"));
  return { comparisons, isCut: answer?.silence === undefined && answer?.complete === false && !comparisons.some(({ fit }) => fit === "match"), ...(silence !== undefined && { silence }) };
}

export function searchTitle(claim: ClaimedWork, inquiry: Inquiry, registry: TitleRegistry): Search {
  const words = wordsFor(registry, claim);
  if (words.length === 0) return { comparisons: [], silence: "no_identifier" };
  const question = { ask: "title", registry, words: words.join(" ") } as const;
  let search = askTitle(claim, inquiry, question);
  // Too many titles contain these words: ask for the ones by this author. Only DBLP finds `O'Neil` however it is spelt.
  const author = registry === "arxiv" || (registry !== "dblp" && hasApostrophe(claim)) ? undefined : surnameOf(claim);
  if (search.isCut && author !== undefined) {
    const narrowed = askTitle(claim, inquiry, { ...question, author });
    search = { ...narrowed, comparisons: unique([...search.comparisons, ...narrowed.comparisons]) };
  }
  return search.isCut ? { ...search, silence: "ambiguous_match" } : search;
}

/** All but Crossref want every word of a title, so one slip hides the work. Half of the words are enough to find it, in DBLP together with the first author. */
function searchHalves(claim: ClaimedWork, inquiry: Inquiry, registry: TitleRegistry): Search {
  const words = wordsFor(registry, claim);
  const author = surnameOf(claim);
  if (registry === "crossref" || (registry === "dblp" && author === undefined)) return { comparisons: [] };
  const middle = Math.ceil(words.length / 2);
  const halves = [words.slice(0, middle), words.slice(middle)].filter((half) => half.length > 0).map((half) => askTitle(claim, inquiry, { ask: "title", registry, words: half.join(" "), ...(registry === "dblp" && { author: author! }) }));
  const silence = halves.map((half) => (half.isCut ? "ambiguous_match" : half.silence)).find((reason) => reason !== undefined);
  return { comparisons: halves.flatMap(({ comparisons }) => comparisons), ...(silence && { silence }) };
}

function identifyByTitle(claim: ClaimedWork, inquiry: Inquiry): Finding {
  const registries: TitleRegistry[] = isOnArxiv(claim) ? ["dblp", "openalex", "arxiv", "crossref"] : [...EVERYWHERE];
  // Where DBLP has the papers in full, nobody needs the word of OpenAlex.
  const judges: TitleRegistry[] = isIndexedByDblp(claim.venue ?? "") ? ["dblp", "crossref"] : registries;
  let comparisons: Comparison[] = [];
  let silence: CheckReason | undefined;
  for (const [i, registry] of [...registries, ...registries].entries()) {
    const isAgain = i >= registries.length;
    if (isAgain && comparisons.length > 0) break;
    const more = (isAgain ? searchHalves : searchTitle)(claim, inquiry, registry);
    if (more.silence === "no_identifier") return { outcome: unsure("no_identifier"), comparisons };
    comparisons = unique([...comparisons, ...more.comparisons]);
    if (judges.includes(registry)) silence ??= more.silence;
    const matches = comparisons.filter(({ fit }) => fit === "match");
    if (matches.length > 0) {
      const best = bestOf(claim, matches);
      const flags = flagsOf(claim, best, matches);
      const outcome = { verdict: "pass" as const, flags };
      // One record that agrees in every field is enough. But a copy in a repository does not tell of a retraction, and neither does whoever is silent about the article.
      const isCopy = best.work.ids[0]!.startsWith("openalex:");
      if (i >= registries.length - 1 || (flags.length === 0 && !isCopy)) return { outcome: isCopy && silence ? unsure(silence) : outcome, resolved: best.work.ids[0]!, comparisons };
    }
    if (inquiry.open.length > 0) return { outcome: PENDING, comparisons };
  }

  const doubtful = comparisons.filter(({ fit }) => fit in REASONS);
  const nearest = doubtful.length > 0 ? bestOf(claim, doubtful) : undefined;
  const seen = { comparisons, ...(nearest && { suggestion: nearest.work }) };
  const preprint = doubtful.find(({ work }) => work.ids.some((id) => id.startsWith("arxiv:")));
  const earlier = preprint && earlierVersion(claim, preprint, inquiry);
  if (earlier && "state" in earlier) return { outcome: earlier.state === "silent" ? unsure(earlier.reason) : PENDING, ...seen };
  if (earlier?.fit === "match") return { outcome: { verdict: "pass", flags: flagsOf(claim, earlier, [earlier]) }, resolved: earlier.work.ids[0]!, comparisons: [earlier, ...comparisons.filter((one) => one !== preprint)] };
  const renamed = nearest && underFirstTitle(claim, nearest, inquiry);
  if (renamed) return { outcome: renamed, resolved: nearest.work.ids[0]!, ...seen };
  if (nearest && isSameButOne(claim, nearest)) return { outcome: silence ? unsure(silence) : convict(nearest, comparisons), ...seen };
  const isAmbiguous = comparisons.some(({ fit }) => fit === "unconfirmed");
  const unknown = { outcome: unsure(nearest || isAmbiguous ? "ambiguous_match" : "no_independent_record"), ...seen };
  if (!isIndexed(claim, inquiry.indexedUntil)) return unknown;
  if (silence || isAmbiguous) return { outcome: unsure(silence ?? "ambiguous_match"), ...seen };
  // Nobody found it, which means something only where the registries have the journal.
  if (claim.venue !== undefined && !isOnArxiv(claim) && !isIndexedByDblp(claim.venue)) {
    const journals = inquiry.ask({ ask: "venue", name: claim.venue.replace(/\.(?=\p{L})/gu, ". ") });
    if (journals?.silence) return { outcome: unsure(journals.silence), ...seen };
    if (!journals?.names.some((journal) => isJournal(journal, claim.venue!))) return unknown;
  }
  return { outcome: nearest ? convict(nearest, comparisons) : fail("not_found"), ...seen };
}

/**
 * A record with the same title in the same venue that differs only in the year, or only in the
 * authors, is the work itself, also where registries miss too much to conclude anything from
 * their "no".
 */
function isSameButOne(claim: ClaimedWork, { title, venue, year, authors, fit }: Comparison): boolean {
  if (title.status !== "same" || venue !== "same" || isShort(claim)) return false;
  return fit === "authors" ? year === "same" : fit === "year" && authors.status === "same" && claim.authors.length > 1;
}

const isOnArxiv = ({ kind, venue }: ClaimedWork): boolean => kind === "preprint" && /arxiv|corr/.test(fold(venue ?? ""));

/** Before this year the registries miss too much to conclude anything from their "no". */
const INDEXED_SINCE = 1995;

/** Whether the registries together would know the work if it existed. */
function isIndexed(claim: ClaimedWork, indexedUntil: number | undefined): boolean {
  const { title = "", year, venue = "", kind, isForthcoming, isTranslated } = claim;
  // Works in other languages are indexed far worse, and a title in the wrong encoding is no English either.
  if (wordsOf(title).length < 4 || !isEnglish(title) || isTranslated || isForthcoming) return false;
  if (year === undefined || year < INDEXED_SINCE || indexedUntil === undefined || year > indexedUntil) return false;
  if (/workshop|technical report|thesis|\bblog|newsletter|website|online|documentation|manual|white ?paper|press release|github|medium\.com|substack/.test(fold(venue))) return false;
  return kind === "article" || kind === "conference" || isOnArxiv(claim);
}

/** Of several records of one work, the one the entry describes: that of its journal and not a copy in a repository, then its year, its kind, and one with a DOI. */
function bestOf(claim: ClaimedWork, matches: Comparison[]): Comparison {
  const score = ({ work, year, venue, title, authors }: Comparison) => [venue === "same", year === "same", work.kind === claim.kind, title.status === "same", authors.status === "same", work.ids[0]?.startsWith("doi:") ?? false].reduce((sum, good) => sum * 2 + Number(good), 0);
  return matches.toSorted((a, b) => score(b) - score(a))[0]!;
}
