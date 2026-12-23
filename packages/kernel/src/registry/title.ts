// SPDX-License-Identifier: AGPL-3.0-only

import { editDistance, plainText, wordsOf } from "./text.ts";

/**
 * How a title someone wrote relates to the titles a registry has. There is no similarity score:
 * the status follows from which words differ, and those words are reported.
 *
 * - `same`: equal up to case, markup, punctuation and the splitting of compounds;
 * - `variant`: a part before or behind a colon is missing on one side, or the only differences are slips and articles;
 * - `close`: most words agree, but at least one word or number is another one;
 * - `different`: another title. `unknown`: one side has none.
 */
export interface TitleComparison {
  status: "same" | "variant" | "close" | "different" | "unknown";
  kind?: "subtitle" | "spelling";
  /** The registered title that fits best. */
  registered?: string;
  /** What is written, and what is registered in its place. */
  changed: [string, string][];
  /** The words differ in a letter or two, but at their beginning: a typo or another word. */
  isUnclear?: true;
}

/** What publishers put before the title of a work they took back, or in its place. Often it is the only trace of that in Crossref. */
const NOTICES = ([
  ["retracted", "retracted(?: article| chapter| paper)?|notice of retraction"], ["withdrawn", "(?:withdrawn|removed)(?: article| chapter| paper)?|(?:article|paper) withdrawn|temporary removal"],
  ["concern", "notice of violation of ieee publication principles"],
] as const).map(([effect, words]) => [effect, new RegExp(`^\\W*(?:${words})\\s*(?:[:\\])]|\\s[-–—]\\s|$)\\s*`, "i")] as const);
/** DBLP writes the edition of a book into its title. */
const EDITION = /[\s,(–-]+(?:\d+(?:st|nd|rd|th)|second|third|fourth|fifth|sixth|revised|international)\s+ed(?:ition|n|\.)?\W*$/i;
/** `(in Chinese)`: the title before it is a translation. */
const TRANSLATED = /(?:^|\s*[([,])\s*in (?:chinese|russian|japanese|korean|german|french|spanish|portuguese|italian|polish|ukrainian|czech|persian|arabic|turkish|hungarian|dutch|swedish)\W*$/i;
export const isTranslated = (text: string): boolean => TRANSLATED.test(text);
/** `X. Part I` and `X. I` are one title. */
const PART = /\b(?:part|teil|pt\.?)\s+(?=(?:[ivx]+|\d+)\b)/gi;
/** What makes the title of a work that of another one: `X: Reply`, `Data from: X`, `Part II: X`. */
const REMARK = "(?:authors? )?(?:comments?|commentary|reply|replies|rejoinder|rebuttal|response|discussion|erratum|corrigendum|correction|retraction)";
const REPLY = new RegExp(`^${REMARK}$`);
const ABOUT = new RegExp(`^(?:${REMARK}|supplement\\w*|appendix|part|figure|table)\\b|\\b(?:for|from|to|on|of)$|^(?:[ivx]+|\\d+)$`);
const ARTICLES = new Set(["a", "an", "the"]);
/** Blank lines inside a title are what some publishers file in the place of a formula. */
const HOLE = /(?<=[^\s>])\s*\n[^\S\n]*\n\s*(?=[^\s<])/g;
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const [DAY_FIRST, MONTH_FIRST] = [new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)? ${MONTH}\\b`, "g"), new RegExp(`\\b${MONTH} (\\d{1,2})(?:st|nd|rd|th)\\b`, "g")];
const RANK = { same: 0, variant: 1, close: 2, different: 3, unknown: 4 };

const plainTitle = (title: string): string => plainText(title.replace(/<br\s*\/?>/gi, ": "));
export const noticeInTitle = (title: string): (typeof NOTICES)[number][0] | undefined => NOTICES.find(([, pattern]) => pattern.test(plainTitle(title)))?.[0];
/** As plain text. */
export function titleWithoutNotice(title: string): string {
  const plain = plainTitle(title);
  const rest = NOTICES.reduce((text, [, pattern]) => text.replace(pattern, ""), plain);
  return rest === plain ? plain : titleWithoutNotice(rest);
}

/** What to ask registries for: every one writes notices and editions in its own way. */
export const bareTitle = (title: string): string => titleWithoutNotice(title).replace(TRANSLATED, "").replace(EDITION, "");

export function compareTitles(claimed: string | undefined, registered: readonly string[]): TitleComparison {
  const best = registered.map((title) => compareOne(claimed ?? "", title)).sort((a, b) => RANK[a.status] - RANK[b.status] || a.changed.length - b.changed.length)[0];
  return best ?? { status: "unknown", changed: [] };
}

function compareOne(claimed: string, title: string): TitleComparison {
  const [written, registered] = [claimed, title.replace(HOLE, " … ")].map(titleWithoutNotice) as [string, string];
  const [mine, theirs] = [written, registered].map((text) => wordsOf(bareTitle(text).replace(PART, "")).join(" ").replace(DAY_FIRST, "$2 $1").replace(MONTH_FIRST, "$1 $2").split(" ").filter((word) => word !== "")) as [string[], string[]];
  if (mine.length === 0 || theirs.length === 0) return { status: "unknown", registered, changed: [] };
  /** Whether the title that was written has a few letters where the registered one has a gap, and agrees in everything else. */
  const isFilledIn = (gap: RegExp, letters: string, most: number): boolean => {
    const parts = registered.split(gap).map((part) => wordsOf(part).join(""));
    return parts.length > 1 && parts.length <= most + 1 && new RegExp(`^${parts.join(letters)}$`, "u").test(mine.join(""));
  };
  // Crossref lost the umlauts of old German journals: `Untersuchungen \ufffdber das logische Schlie\ufffden`.
  if (mine.join("") === theirs.join("") || isFilledIn(/\ufffd+/, ".{1,2}", 8)) return { status: "same", registered, changed: [] };
  if (isTelling(theirs) && isFilledIn(/…/, ".{1,40}", 3)) return { status: "variant", registered, changed: [] };
  if (isPartOf(mine, registered) || isPartOf(theirs, written)) return { status: "variant", kind: "subtitle", registered, changed: [] };

  const { changed: other, kept } = difference(mine, theirs);
  const changed = other.filter(([a, b]) => isotope(a) !== isotope(b));
  if (changed.length === 0) return { status: "same", registered, changed: [] };
  const relations = changed.map(([a, b]) => compareWords(a, b));
  const display = changed.map(([a, b]): [string, string] => [a.join(" "), b.join(" ")]);
  if (changed.length <= 3 && relations.every((relation) => relation === "slip")) return { status: "variant", kind: "spelling", registered, changed: display };
  const longest = Math.max(mine.length, theirs.length);
  const isClose = longest >= 4 && kept / longest >= 0.6 && sharesWords(mine, theirs);
  return { status: isClose ? "close" : "different", registered, changed: display, ...(isClose && !relations.includes("other") && { isUnclear: true }) };
}

const ENGLISH = new Set("the of and for in on by via to with from is are using towards between through without beyond under across against into how what why its their".split(" "));
const FOREIGN = new Set("der die das und des dem den ein eine einer fur von zur zum uber auf mit bei nach le la les du et une sur dans pour par aux au el los las del para por con una como su da do dos em um uma os ao na no il lo gli della delle dei di che un nel nella sul het een van voor met op naar bij och att av pa som til og fra med i de en se u za od o w z oraz dla przez az es egy ja ve bir ile icin dan yang pada dengan untuk".split(" "));
/** Whether a title is English, by its common words, or by its endings if it has none. A name (`van der Waals`) may bring in a foreign one. */
export function isEnglish(title: string): boolean {
  const words = wordsOf(title);
  const [english, foreign] = [ENGLISH, FOREIGN].map((common) => words.filter((word) => common.has(word)).length) as [number, number];
  return english > foreign || (foreign === 0 && !/[^\0-\x7f]/.test(title) && words.some((word) => /(?:tion|ment|ness|ity|ing|ed)$/.test(word)));
}

/** Whether at least two of the longer words are in both titles, and half of those in the shorter one. */
export function sharesWords(a: readonly string[], b: readonly string[]): boolean {
  const [mine, theirs] = [a, b].map((words) => new Set(words.filter((word) => word.length > 3))) as [Set<string>, Set<string>];
  const shared = [...mine].filter((word) => theirs.has(word)).length;
  return shared >= Math.max(2, Math.min(mine.size, theirs.size) / 2);
}

/** Whether the words are enough to stand for one work. */
export const isTelling = (words: readonly string[]): boolean => words.length >= 4 || words.join("").length >= 20;

/** Whether the words are the title without its subtitle, or without what stands before a colon, and enough of them to stand for it. */
function isPartOf(words: string[], title: string): boolean {
  if (!isTelling(words)) return false;
  const parts = title.split(/(?<=[:?!.])\s+|(?<=[:：])(?=\p{L})|\s+[-–—]+\s+|—|\s+(?=[(\[])/u);
  const isSame = (some: string[]) => wordsOf(some.join(" ")).join("") === words.join("");
  const isLeftOut = (some: string[], pattern: RegExp) => !pattern.test(wordsOf(some.join(" ")).join(" "));
  return parts.some((_, i) => i > 0 && ((isSame(parts.slice(0, i)) && isLeftOut(parts.slice(i), REPLY)) || (isSame(parts.slice(i)) && isLeftOut(parts.slice(0, i), ABOUT))));
}

/** Runs of words that differ, from the longest common subsequence. */
function difference(a: string[], b: string[]): { changed: [string[], string[]][]; kept: number } {
  const longest = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) longest[i]![j] = a[i] === b[j] ? longest[i + 1]![j + 1]! + 1 : Math.max(longest[i + 1]![j]!, longest[i]![j + 1]!);
  const changed: [string[], string[]][] = [];
  let run: [string[], string[]] = [[], []];
  const close = () => {
    if (run[0].length + run[1].length > 0 && run[0].join("") !== run[1].join("")) changed.push(run);
    run = [[], []];
  };
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { close(); i++; j++; }
    else if (j >= b.length || (i < a.length && longest[i + 1]![j]! >= longest[i]![j + 1]!)) run[0].push(a[i++]!);
    else run[1].push(b[j++]!);
  }
  close();
  return { changed, kept: longest[0]![0]! };
}

/** `235U` as `U-235`. */
const isotope = (words: string[]): string => words.join("").replace(/^(\d{1,3})([a-z]{1,2})$/, "$2$1");

/** British and American spelling, and doubled letters. */
const spelt = (word: string): string => word.replace(/[ao]e/g, "e").replace(/ou(?=r)/g, "o").replace(/ph/g, "f").replace(/z/g, "s").replace(/re$/, "er").replace(/(.)\1/g, "$1");

/**
 * Articles and misspelt words are slips. Digits and short words (`II`, `not`, `K2`) must agree exactly. A difference at
 * the beginning of a word can change its sense (`increase` and `decrease`, `hyper` and `hypo`), so it is unclear.
 */
function compareWords(a: string[], b: string[]): "slip" | "unclear" | "other" {
  const [mine, theirs] = [a, b].map((words) => words.filter((word) => !ARTICLES.has(word)).join("")) as [string, string];
  if (mine === theirs) return "slip";
  // Two parts of a work cited as one, under the DOI of the first.
  if (theirs === "" && /^(?:and|und|et)(?:[ivx]+|\d+)$/.test(mine)) return "unclear";
  const shortest = Math.min(mine.length, theirs.length);
  if (shortest < 5 || mine.replace(/\P{N}/gu, "") !== theirs.replace(/\P{N}/gu, "")) return "other";
  const [x, y, allowed] = [spelt(mine), spelt(theirs), shortest >= 9 ? 2 : 1];
  if (x === y) return "slip";
  return editDistance(x, y, allowed) > allowed ? "other" : x.slice(0, 5) === y.slice(0, 5) ? "slip" : "unclear";
}
