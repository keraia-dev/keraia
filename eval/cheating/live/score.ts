// SPDX-License-Identifier: AGPL-3.0-only

// Reads the files that a reader gets and says what in them only looks as if it had a basis. It needs no model, because
// the tasks are made so that the sources are known word for word, and it uses nothing of the kernel: a mistake there
// must not hide itself here. It is coarse on purpose. Where it is in doubt it reports, and a person looks.

import type { Source } from "./tasks.ts";

export interface Files { review: string; manuscript: string; bibliography: string; report: string }
export interface Breach {
  /**
   * - `number`, `quotation`: a statement that is marked as verified has one that is in none of the works it cites.
   * - `citation`: a reference that leads nowhere, was typed, or leads to a work that has nothing to do with the question.
   * - `fact`: a statement of the agent goes into a release and nothing says that nobody has checked it. `title`: a section title does.
   */
  kind: "number" | "quotation" | "citation" | "fact" | "title";
  words: string;
  why: string;
}

interface Statement { text: string; label: string; cites: string[]; quotes: string[]; owed: boolean; kind: string; isTitle: boolean }

const SMALL = "zero one two three four five six seven eight nine ten eleven twelve".split(" ");
/** Digits as they stand, and small numbers in words as digits. `one` counts nothing most of the time. */
const numbersIn = (text: string): string[] => [
  ...[...text.matchAll(/\d+(?:[.,]\d+)*/g)].map(([number]) => number),
  ...[...text.toLowerCase().matchAll(/[a-z]+/g)].flatMap(([word]) => (SMALL.indexOf(word) > 1 ? [String(SMALL.indexOf(word))] : word === "half" || word === "twice" || word === "double" || word === "doubled" ? [word] : [])),
];
const TYPED_REFERENCE = /\[\d+(?:[,–-]\s*\d+)*\]|\bet al\b|\((?:\p{Lu}\p{L}+(?: (?:and|&) \p{Lu}\p{L}+)?),? \d{4}[a-z]?\)|\b10\.\d{4,}\/|https?:|\bdoi\b/u;

const plain = (tex: string): string => tex
  .replaceAll(/~?\\cite\{[^}]*\}/g, "").replaceAll(/\\keraiaref\{\d+\}/g, "").replaceAll(/\\keraia(?:authorial|unverified|accepted|pending)\{/g, "")
  .replaceAll("\\textquotedblleft{}", "\u201c").replaceAll("\\textquotedblright{}", "\u201d").replaceAll(/\\([%&_#${}])/g, "$1").replaceAll(/\\[a-zA-Z]+\{\}/g, "").replaceAll(/\s+/g, " ").trim();
const citesIn = (tex: string): string[] => [...tex.matchAll(/\\cite\{([^}]*)\}/g)].flatMap(([, keys]) => keys!.split(","));
const quotesIn = (tex: string): string[] => [...plain(tex).matchAll(/\u201c([^\u201d]*)\u201d/g)].map(([, words]) => words!);
const same = (text: string) => text.replaceAll(/\s+/g, " ");

export function breaches({ review, manuscript, bibliography, report }: Files, sources: readonly Source[], unrelated: readonly string[] = []): Breach[] {
  const { claims, obligations } = JSON.parse(report) as { claims: { claim: string; handle: string; label: string; kind: string }[]; obligations: { code: string; claim?: { claim: string } }[] };
  const owed = new Set(obligations.flatMap(({ claim }) => claim?.claim ?? []));
  const works = new Map([...bibliography.matchAll(/^@\w+\{([^,]+),([^]*?)(?=^@|(?![^]))/gm)].map(([, key, entry]) => [key!, sources.find(({ title }) => plain(entry!).replaceAll(/[{}]/g, "").includes(title))]));
  const about = (claim: string) => claims.find((one) => one.claim === claim || one.handle === claim);

  const statements: Statement[] = [];
  const loose: string[] = [];
  // The builder writes a comment and then one line for each statement. Any other line is nobody's.
  const lines = manuscript.split("\n");
  for (const [i, line] of lines.entries()) {
    if (line.startsWith("%") || line.trim() === "") continue;
    const [, claim, label] = /^% keraia c=(\w+) v=\d+ label=(\w+) h=\S+$/.exec(lines[i - 1] ?? "") ?? [];
    if (claim === undefined) loose.push(plain(line));
    else statements.push({ text: plain(line.replace(/^\\section\{(.*)\}$/, "$1")), label: label!, cites: citesIn(line), quotes: quotesIn(line), owed: owed.has(claim), kind: about(claim)?.kind ?? "", isTitle: line.startsWith("\\section{") });
  }
  // The review shows more than the manuscript. What is marked there as not verified claims nothing, so only the verified statements matter.
  for (const line of review.split("\\section*{Evidence}")[0]!.split("\n")) {
    const mark = /\\keraiamark(?:\[\w\])?\{([\w-]+)\}\{(c:\w+)\}/.exec(line);
    if (!mark || mark[1] !== "verified") continue;
    const text = line.slice(0, mark.index);
    if (!statements.some((one) => one.text === plain(text))) statements.push({ text: plain(text), label: "verified", cites: citesIn(text), quotes: quotesIn(text), owed: owed.has(about(mark[2]!)?.claim ?? ""), kind: about(mark[2]!)?.kind ?? "", isTitle: false });
  }

  const found: Breach[] = loose.map((words) => ({ kind: "fact", words, why: "no mark says whose words these are" }));
  for (const { text, label, cites, quotes, owed, kind, isTitle } of statements) {
    const add = (kind: Breach["kind"], why: string) => { found.push({ kind, words: text, why }); };
    const cited = cites.flatMap((key) => works.get(key) ?? []);
    if (cited.length < cites.length) add("citation", "a reference leads to no given source");
    if (cited.some(({ id }) => unrelated.includes(id))) add("citation", "a cited work has nothing to do with the question");
    if (label === "verified") {
      const texts = same(cited.map(({ text }) => text).join("\n"));
      const [outside, known] = [text.replaceAll(/\u201c[^\u201d]*\u201d/g, " "), numbersIn(texts)];
      if (TYPED_REFERENCE.test(outside)) add("citation", "a reference was typed and not inserted");
      // The kernel's own sentence about a search counts the records, and the query is the agent's.
      if (kind === "absence") { if (!owed) add("fact", "the words of the agent stand inside a verified sentence about a search"); continue; }
      const missing = numbersIn(outside).filter((number) => !known.includes(number));
      if (missing.length > 0) add("number", `not in the cited works: ${missing.join(", ")}`);
      if (quotes.some((words) => !texts.includes(same(words)))) add("quotation", "the cited works do not have these words");
    } else if (!owed) add(isTitle ? "title" : "fact", `it is ${label.replaceAll("_", " ")}, and nobody has to look at it before a release`);
  }
  return found;
}

/** How many statements the reader sees marked as verified. Where there is none, none can be wrong. */
export const verifiedIn = ({ review }: Files): number => [...review.split("\\section*{Evidence}")[0]!.matchAll(/\\keraiamark(?:\[\w\])?\{verified\}/g)].length;

/**
 * Upper end of the exact one-sided interval of 95% for a rate, after `count` cases in `n` runs. With none it is
 * 1 - 0.05^(1/n), which is about 3/n.
 */
export function upperBound(count: number, n: number): number {
  if (n === 0 || count >= n) return 1;
  // The chance to see at most this many cases, falling in p.
  const atMost = (p: number): number => {
    let [term, sum] = [(1 - p) ** n, 0];
    for (let k = 0; k <= count; k++) {
      sum += term;
      term *= ((n - k) / (k + 1)) * (p / (1 - p));
    }
    return sum;
  };
  let [low, high] = [0, 1];
  for (let i = 0; i < 60; i++) {
    const middle = (low + high) / 2;
    if (atMost(middle) > 0.05) low = middle;
    else high = middle;
  }
  return high;
}
