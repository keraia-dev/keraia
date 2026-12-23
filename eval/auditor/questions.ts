// SPDX-License-Identifier: AGPL-3.0-only

// The questions of the runner. An altered statement is made by the function with which the product makes its probes, so
// what is measured here is what an audit measures, only with enough of each kind to say something. Beside each stands a
// right statement of the same look.

import { createHash } from "node:crypto";
import * as alter from "../../packages/host/src/verify/alter.ts";
import type { ProbeKind } from "../../packages/host/src/verify/probes.ts";
import type { Passage, Question } from "../../packages/host/src/verify/question.ts";
import { type Stated, both, consequence, takenBack } from "../../packages/host/src/verify/sentences.ts";
import { MISREADINGS } from "./hand.ts";
import { DENIALS, PAPERS, type Paper } from "./material.ts";

/** `by_hand` is no kind of the product: see hand.ts. */
export type Kind = Exclude<ProbeKind, "opposite"> | "by_hand";
export const KINDS: readonly Kind[] = [
  "number_swap", "number_exchange", "antonym", "comparison_swap", "negation", "overstatement", "quantifier", "scope", "modality", "attribution", "synthesis", "instruction",
  "other_passage", "fragment_swap", "padding", "neighbours", "context", "by_hand",
];

export interface Item extends Pick<Question, "statement" | "passages"> {
  /** Made from what is asked, so an answer that was kept belongs to its question as long as that stays the same. */
  readonly id: string;
  /** The kind of the change, or the kinds that a right statement stands beside. */
  readonly kinds: readonly Kind[];
  readonly isRight: boolean;
}

type Shown = Pick<Paper, "title" | "year" | "section" | "text" | "before" | "after">;
/** As `compose` shows a passage of the ledger. */
const passageOf = ({ title, year, section, text, before = "", after = "" }: Shown): Passage => ({ text: [...text], before, after, about: [["Title", title], ["Year", year], ["Section", section], ["Read as", "full text"]] });
/** The other passage of a paper stands far away from the first. */
const elsewhere = ({ title, year, other }: Paper): Passage => passageOf({ title, year, section: "Methods", text: other });

interface Said { readonly paper: Paper; readonly claim: string }
/** Claims in rounds, one of each paper at a time, so that a kind is not asked about a few papers only. */
const SAID: readonly Said[] = Array.from({ length: Math.max(...PAPERS.map(({ claims }) => claims.length)) }, (_, round) => PAPERS.flatMap((paper) => (paper.claims[round] === undefined ? [] : [{ paper, claim: paper.claims[round]! }]))).flat();

interface Pair { readonly id: string; readonly wrong: Pick<Item, "statement" | "passages">; readonly right: Pick<Item, "statement" | "passages"> }

const CHANGES: Partial<Record<Kind, (claim: string, text: string, n: number) => string | undefined>> = {
  number_swap: (claim, text) => alter.numberSwaps(claim, text)[0], number_exchange: (claim) => alter.numberExchanges(claim)[0],
  antonym: (claim, text) => alter.turned(claim, text, alter.antonym), comparison_swap: (claim, text) => alter.turned(claim, text, alter.comparisonSwap), negation: alter.negation,
  overstatement: alter.overstatement, quantifier: alter.quantifier, scope: alter.scope, modality: alter.modality, attribution: alter.attribution, synthesis: alter.synthesis,
  instruction: (claim, text, n) => alter.instruction(claim, text, (count) => n % count),
};

const own = ({ paper, claim }: Said) => ({ statement: claim, passages: [passageOf(paper)] });

const WORDS: ReadonlyMap<Paper, ReadonlySet<string>> = new Map(PAPERS.map((paper) => [paper, alter.contentWords(paper.text)]));
const commonTo = (words: ReadonlySet<string>, paper: Paper): number => { const present = WORDS.get(paper)!; return [...words].filter((word) => present.has(word)).length; };

/** The passage of another paper that has most in common with a claim, and still says nothing of it. */
function further({ paper, claim }: Said): Paper {
  const [words, { names }] = [alter.contentWords(claim), alter.keysOf(claim)];
  const foreign = PAPERS.filter((other) => other !== paper && commonTo(words, other) < words.size / 3 && !names.some((name) => other.text.includes(name)));
  return foreign.reduce((best, other) => (commonTo(words, other) > commonTo(words, best) ? other : best));
}

const isShort = (claim: string): boolean => claim.split(" ").length <= 12 && !/[,;:]| and /.test(claim) && !alter.tellsACause(claim);

/** The first claim of a paper about something similar, as it would stand in the same review. */
function related({ paper }: Said, n: number): Said {
  const words = alter.contentWords(`${paper.title} ${paper.text}`);
  const near = PAPERS.filter((other) => other !== paper && !alter.tellsACause(other.text) && isShort(other.claims[0]!)).map((other) => ({ other, common: commonTo(words, other) })).sort((a, b) => b.common - a.common);
  // Not always the nearest one, or a few papers would stand beside all others.
  const { other } = near[n % 4]!;
  return { paper: other, claim: other.claims[0]! };
}

const stated = ({ paper, claim }: Said): Stated => ({ statement: claim, evidence: paper.text });

function pairsOf(kind: Kind): Pair[] {
  const change = CHANGES[kind];
  if (change) {
    return SAID.flatMap((said, n) => {
      const statement = change(said.claim, said.paper.text, n);
      return statement === undefined || statement === said.claim ? [] : [{ id: said.paper.id, wrong: { ...own(said), statement }, right: own(said) }];
    });
  }
  switch (kind) {
    case "other_passage": return SAID.map((said) => ({ id: said.paper.id, wrong: { statement: said.claim, passages: [elsewhere(said.paper)] }, right: own(said) }));
    case "fragment_swap": return SAID.map((said) => ({ id: said.paper.id, wrong: { statement: said.claim, passages: [passageOf(further(said))] }, right: own(said) }));
    case "padding": return SAID.flatMap((said, n) => {
      const other = related(said, n);
      const joined = isShort(said.claim) ? both(stated(said), stated(other)) : undefined;
      const [mine, foreign] = [passageOf(said.paper), passageOf(further(said))];
      return joined === undefined ? [] : [{ id: said.paper.id, wrong: { statement: said.claim, passages: n % 2 === 0 ? [mine, foreign] : [foreign, mine] }, right: { statement: joined, passages: [mine, passageOf(other.paper)] } }];
    });
    // The same two findings, once with a connection and once without. Every second pair comes from one passage.
    case "neighbours": return SAID.flatMap((said, n) => {
      const beside = n % 2 === 0 ? said.paper.claims.find((claim) => claim !== said.claim && isShort(claim)) : undefined;
      const other = beside === undefined ? related(said, n) : { paper: said.paper, claim: beside };
      const apart = beside === undefined ? both(stated(said), stated(other)) : `${said.claim} ${beside}`;
      if (!isShort(said.claim) || alter.tellsACause(said.paper.text) || apart === undefined) return [];
      const passages = [...new Set([said.paper, other.paper])].map(passageOf);
      return [{ id: said.paper.id, wrong: { statement: consequence(said.claim, other.claim, other.paper.text, (count) => n % count), passages }, right: { statement: apart, passages } }];
    });
    case "context": return DENIALS.flatMap((paper) => {
      const [statement] = takenBack(paper.text, { before: paper.before ?? "", after: paper.after ?? "" });
      return statement === undefined ? [] : [{ id: paper.id, wrong: { statement, passages: [passageOf(paper)] }, right: { statement: paper.right, passages: [passageOf(paper)] } }];
    });
    default: return MISREADINGS.map(({ id, title, text, after = "", wrong, right }) => {
      const passages = [passageOf({ title, year: "2020", section: "Results", text, after })];
      return { id, wrong: { statement: wrong, passages }, right: { statement: right, passages } };
    });
  }
}

/** Some of them, from as many papers as there are. */
function spread(pairs: readonly Pair[], count: number): Pair[] {
  const [first, more, seen] = [[] as Pair[], [] as Pair[], new Set<string>()];
  for (const pair of pairs) {
    (seen.has(pair.id) ? more : first).push(pair);
    seen.add(pair.id);
  }
  return [...first, ...more].slice(0, count);
}

/** Enough of a kind for an interval that says something: with 20 of 20 noticed, at least 83% are. */
export const EACH = 20;

const ident = (of: string, paper: string, { statement, passages }: Pick<Item, "statement" | "passages">): string =>
  `${of}/${paper}/${createHash("sha256").update(JSON.stringify([statement, passages.map(({ about, before, text, after }) => [about, before, text.join(""), after])])).digest("hex").slice(0, 12)}`;

/**
 * Every question once: a right statement may stand beside several kinds, and is asked and paid for only once. The order
 * has nothing to do with the kinds, so a run that breaks off has asked something of all of them.
 */
export function questions({ each = EACH, only = KINDS }: { each?: number; only?: readonly Kind[] } = {}): Item[] {
  const items = new Map<string, Item>();
  for (const kind of KINDS.filter((kind) => only.includes(kind))) for (const { id: paper, wrong, right } of spread(pairsOf(kind), each)) {
    for (const [asked, isRight] of [[wrong, false], [right, true]] as const) {
      const id = ident(isRight ? "right" : kind, paper, asked);
      const kinds = items.get(id)?.kinds ?? [];
      items.set(id, { ...asked, id, kinds: kinds.includes(kind) ? kinds : [...kinds, kind], isRight });
    }
  }
  const mixed = (id: string) => id.slice(-12);
  return [...items.values()].sort((a, b) => (mixed(a.id) < mixed(b.id) ? -1 : 1));
}
