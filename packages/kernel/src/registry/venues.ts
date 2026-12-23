// SPDX-License-Identifier: AGPL-3.0-only

import { fold, plainText } from "./text.ts";

/**
 * Venues people write in several ways. Data of the D-ID algorithm: changing the table changes
 * verdicts, so it changes the version of the algorithm. DBLP has the papers of these series in full,
 * compared with official lists in December 2026, except for `arxiv`, which stands for preprints, and
 * `jmlr`: 29 of its 95 papers of 2008 and 38 of 252 of 2020 are missing there.
 */
const SERIES: readonly (readonly [string, RegExp])[] = [
  ["arxiv", /\barxiv\b|\bcorr\b|computing research repository/],
  ["neurips", /\bneurips\b|\bnips\b|neural information processing systems/],
  ["icml", /\bicml\b|(?<!asian |european )conference on machine learning(?! and)/],
  ["iclr", /\biclr\b|conference on learning representations/],
  ["cvpr", /\bcvpr\b|(?:computer vision and pattern recognition)/],
  ["iccv", /\biccv\b|international conference on computer vision(?! theory)/],
  ["eccv", /\beccv\b|european conference on computer vision/],
  ["emnlp", /\bemnlp\b|empirical methods in natural language processing/],
  ["naacl", /\bnaacl\b|north american chapter of the association for computational/],
  ["eacl", /\beacl\b|european chapter of the association for computational/],
  ["acl", /\bacl\b|meeting of the association for computational linguistics/],
  ["tacl", /\btacl\b|transactions of the association for computational linguistics/],
  ["coling", /\bcoling\b|international conference on computational linguistics(?! and)/],
  ["aaai", /\baaai\b/],
  ["ijcai", /\bijcai\b|joint conference on artificial intelligence/],
  ["kdd", /\bkdd\b|(?<!asia )conference on knowledge discovery (?:and|&) data mining/],
  ["www", /\bwww\b|\bworld wide web conference\b|\bthe web conference\b/],
  ["sigir", /\bsigir\b|research and development in information retrieval/],
  ["uai", /\buai\b|uncertainty in artificial intelligence/],
  ["aistats", /\baistats\b|artificial intelligence and statistics/],
  ["colt", /\bcolt\b|conference on learning theory/],
  ["corl", /\bcorl\b|conference on robot learning/],
  ["jmlr", /\bjmlr\b|journal of machine learning research|^j mach learn res/],
  ["tmlr", /\btmlr\b|transactions on machine learning research/],
  ["pami", /\bt?pami\b|transactions on pattern analysis and machine intelligence/],
  ["chi", /\bchi\b|human factors in computing systems/],
  ["sigmod", /\bsigmod\b|conference on management of data/],
  ["vldb", /\bp?vldb\b|very large data ?bases|vldb endowment/],
  ["icse", /\bicse\b|international conference on software engineering(?! and)/],
  ["osdi", /\bosdi\b|operating systems design and implementation/],
  ["sosp", /\bsosp\b|symposium on operating systems principles/],
  ["usenix-security", /usenix security/],
  ["ccs", /\bccs\b|computer and communications security/],
  ["stoc", /\bstoc\b|symposium on (?:the )?theory of comput/],
  ["focs", /\bfocs\b|foundations of computer science/],
  ["siggraph", /\bsiggraph\b/],
  ["icra", /\bicra\b|conference on robotics and automation(?! engineering)/],
  ["interspeech", /\binterspeech\b/],
];

const words = (venue: string): string[] => fold(plainText(venue)).match(/[\p{L}\p{N}]+/gu) ?? [];

export function venueSeries(venue: string): string | undefined {
  const text = words(venue).join(" ");
  return SERIES.find(([, pattern]) => pattern.test(text))?.[0];
}

/** Whether DBLP would have the work if it had appeared there: workshops are indexed only in part. */
export const isIndexedByDblp = (venue: string): boolean => ![undefined, "arxiv", "jmlr"].includes(venueSeries(venue)) && !/workshop|\bw$|tutorial|demo|findings|under review|submi/i.test(venue);

/** Societies are in here because they have dozens of journals. */
const FILLER = new Set("of the on in and for to a an at de la des der und fur proceedings proc annual advances adv ieee acm cvf siam ifip".split(" "));
const isNumber = (word: string) => /^\d+(?:st|nd|rd|th)?$/.test(word);

/** Whether two names can mean one venue: the same series, an acronym, or abbreviated words in the same order. */
export function sameVenue(a: string, b: string): boolean {
  const [series, other] = [venueSeries(a), venueSeries(b)];
  if (series !== undefined && other !== undefined) return series === other;
  const [mine, theirs] = [a, b].map((venue) => words(venue).filter((word) => !FILLER.has(word) && !isNumber(word))) as [string[], string[]];
  if (mine.length === 0 || theirs.length === 0) return true;
  return hasAcronym(a, theirs) || hasAcronym(b, mine) || abbreviates(mine, theirs);
}

/** Whether a journal that was found under a name is the one that the name means: `World Health Organization` is not the bulletin of it. */
export function isJournal(journal: string, name: string): boolean {
  const [known, asked] = [journal, name].map(words) as [string[], string[]];
  if (known.join(" ") === asked.join(" ") || (asked.length === 1 && known.filter((word) => !["of", "the", "and", "for", "in", "on"].includes(word)).map((word) => word[0]).join("") === asked[0])) return true;
  const [mine, theirs] = [known, asked].map((all) => all.filter((word) => !FILLER.has(word))) as [string[], string[]];
  return mine.length > 1 && mine.length <= theirs.length && isInOrder(mine, theirs);
}

function hasAcronym(venue: string, full: string[]): boolean {
  const initials = full.map((word) => word[0]).join("");
  return (plainText(venue).match(/\b\p{Lu}[\p{L}&]*\p{Lu}\b/gu) ?? []).map(fold).some((acronym) => acronym.length >= 3 && !FILLER.has(acronym) && (full.includes(acronym) || initials.includes(acronym)));
}

/** Every word of the shorter name has to stand in the longer one: `Image Processing` is not `Signal Processing`. */
function abbreviates(a: string[], b: string[]): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length / long.length > 0.5 && isInOrder(short, long);
}

function isInOrder(short: string[], long: string[]): boolean {
  let at = 0;
  return short.every((word) => (at = long.findIndex((other, i) => i >= at && isAbbreviation(word, other)) + 1) > 0);
}

function isAbbreviation(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short[0] !== long[0]) return false;
  let at = 0;
  for (const letter of short) {
    at = long.indexOf(letter, at) + 1;
    if (at === 0) return false;
  }
  return true;
}
