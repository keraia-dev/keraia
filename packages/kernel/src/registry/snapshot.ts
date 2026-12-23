// SPDX-License-Identifier: AGPL-3.0-only

import type { AlgorithmId, CheckReason, SourceId, TextStructure, Verdict } from "@keraia/schema";
import type { Person } from "./names.ts";
import { isTelling, titleWithoutNotice } from "./title.ts";
import { wordsOf } from "./text.ts";

export const SNAPSHOT_IDENTITY_ALGORITHM: AlgorithmId = "D-SNAPSHOT-ID@1";

const PAGES = 2;
/** Fewer letters than this is a scan or a cover, and says nothing about the work. */
const ENOUGH = 500;
/** Characters in which a heading and the names below it stand. */
const TOP = 1500;
/** What stands before the title of a work in the title of another one. `Review` alone is only the kind of the article. */
const ABOUT = /(?:(?:comment(?:s|ary)?|reply|response|rejoinder|discussion|review|correction|retraction(?:note|notice)?)(?:on|to|of|for)|erratum(?:to|for)?|corrigendum(?:to|for)?|addendum(?:to|for)?)(?:the)?(?:paper|article)?$/;

/**
 * D-SNAPSHOT-ID: whether the file is the work it is filed under. The title has to stand on its
 * first two pages; arXiv stamps the ID on the first page, and that decides alone. A file that has
 * plenty of text but few words of the title is another work, and so is a comment on the work.
 */
export function deriveSnapshotIdentity(work: { ids: readonly SourceId[]; titles: readonly string[]; authors: readonly Person[] }, content: { text: string; pages: TextStructure["pages"] }): { verdict: Verdict; reason?: CheckReason } {
  const end = content.pages[Math.min(PAGES, content.pages.length) - 1]?.[1];
  const beginning = end === undefined ? content.text : firstCodePoints(content.text, end);
  const stamp = /\barXiv:\s?(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})v\d+\s*\[/.exec(beginning)?.[1];
  const preprints = work.ids.filter((id) => id.startsWith("arxiv:"));
  if (stamp !== undefined && preprints.length > 0) return preprints.includes(`arxiv:${stamp}`) ? { verdict: "pass" } : { verdict: "fail", reason: "other_work" };

  const words = wordsOf(beginning);
  // Without spaces, so that hyphenation and line breaks do not matter.
  const text = words.join("");
  const titles = work.titles.map((title) => wordsOf(titleWithoutNotice(title))).filter((title) => title.length > 0);
  const [long, short] = [titles.filter(isTelling), titles.filter((title) => !isTelling(title))].map((some) => some.map((title) => title.join(""))) as [string[], string[]];
  const places = long.map((title) => text.indexOf(title)).filter((at) => at >= 0);
  if (places.length > 0) return places.some((at) => !ABOUT.test(text.slice(0, at))) ? { verdict: "pass" } : { verdict: "fail", reason: "other_work" };
  // `Deep learning` stands in the text of many works, so it has to be a line at the top, next to the name of the first author.
  const top = firstCodePoints(beginning, TOP);
  const lines = top.split("\n").map((line) => wordsOf(line).join(""));
  const [author] = work.authors.map((person) => wordsOf("literal" in person ? person.literal : person.family).join(""));
  if (author && lines.join("").includes(author) && short.some((title) => lines.includes(title))) return { verdict: "pass" };

  const known = new Set(words);
  const share = Math.max(0, ...titles.map((title) => title.filter((word) => known.has(word)).length / title.length));
  return text.length >= ENOUGH && titles.length > 0 && share < 0.5 ? { verdict: "fail", reason: "other_work" } : { verdict: "inconclusive", reason: "title_not_in_text" };
}

function firstCodePoints(text: string, count: number): string {
  let at = 0;
  for (let i = 0; i < count && at < text.length; i++) at += text.codePointAt(at)! > 0xffff ? 2 : 1;
  return text.slice(0, at);
}
