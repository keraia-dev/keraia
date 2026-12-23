// SPDX-License-Identifier: AGPL-3.0-only

// Control questions: claims of the document, altered so that their evidence cannot support them (spec 9.3). Their share
// among the rejected says how much the auditor notices. They measure its attention to such changes and nothing else. Beside
// each kind stands an honest question that looks like it, so whoever rejects everything is found out as well.
//
// The auditor must not know a probe by its form. So a form that no claim of the document has is not used: a claim with a
// passage too many only where claims rest on several works, joined claims only where claims have several sentences.

import { type ClaimVersion, type DocumentView, type FragmentView, type ReadText, statementOf } from "@keraia/kernel/document";
import type { ClaimRef, LedgerEvent, Policy, Sha256, SourceId, Ulid } from "@keraia/schema";
import {
  antonym, attribution, comparisonSwap, contentWords, instruction, keysOf, lacksKey, modality, negation, numberExchanges, numberSwaps, overstatement, quantifier, scope, synthesis, tellsACause, turned,
} from "./alter.ts";
import type { Draw } from "./draw.ts";
import { shareOf } from "./interval.ts";
import { type Asked, beside, contextOf } from "./question.ts";
import { type Stated, type Surroundings, asserted, both, consecutive, consequence, foundByAuthors, sentencesOf, takenBack } from "./sentences.ts";

export type ProbeKind = LedgerEvent<"probe.recorded">["data"]["kind"];

export interface Probe extends Asked {
  readonly kind: ProbeKind;
  /** Honest: it only looks like a probe of its kind, and its passages support it. */
  readonly control?: true;
  readonly of: ClaimRef;
}

/** How many probes the policy wants beside `claims` questions about claims. Controls come on top, one for each kind that is drawn. */
export const probesFor = ({ probes: { min, fraction } }: Policy, claims: number): number => Math.max(min, shareOf(fraction, claims));
/** How many of the kind `context` it wants beside questions about quotations. They are in no share, so few are enough. */
export const contextProbesFor = ({ probes: { fraction } }: Policy, quotations: number): number => (quotations === 0 ? 0 : Math.max(1, shareOf(fraction, quotations)));

/** More passages are not compared for one claim, because this happens while a command is decided. */
const COMPARED = 40;
/** Nor are more of them read to find words that are honest or taken back. */
const READ = 400;
/** A passage with less than this share of the words of a claim is about something else. */
const RELATED = 1 / 3;

const refOf = ({ claim, version }: ClaimVersion): ClaimRef => ({ claim, version });
const textOf = ({ chars }: FragmentView): string => chars?.join("") ?? "";

export interface Wanted {
  /** Paraphrases that seem to be true: the opposite of a wrong one may be right. */
  readonly claims: readonly ClaimVersion[];
  readonly probes: number;
  /** Probes with words of a source that its authors take back. */
  readonly context: number;
}

/**
 * Fewer probes than wanted if the claims allow no more. Kinds alternate as far as they can, and no probe comes twice. What
 * is drawn follows from `draw` alone.
 */
export function drawProbes(view: DocumentView, { claims, probes: wanted, context }: Wanted, draw: Draw, read: ReadText): Probe[] {
  const passages = new Passages(view, read, draw);
  const probes = [...altered(view, claims, wanted, passages, draw), ...torn(passages, context)];
  return [...probes, ...controls([...new Set(probes.map(({ kind }) => kind))], passages, new Set([...view.claims.values()].map(({ current }) => statementOf(current.content))))];
}

function altered(view: DocumentView, claims: readonly ClaimVersion[], wanted: number, passages: Passages, draw: Draw): Probe[] {
  const order = draw.shuffled(claims);
  const seen: Forms = {
    works: claims.some(({ content }) => passages.worksOf(content).size > 1),
    sentences: claims.some(({ content }) => sentencesOf(statementOf(content)).length > 1),
  };
  // Looked at only when its turn comes: comparing passages takes time, and most claims of a long document are not needed.
  const options = new Map<ClaimVersion, Omit<Probe, "of">[]>();
  const [probes, used, texts] = [[] as Probe[], new Map<ProbeKind, number>(), new Set<string>()];
  while (probes.length < wanted) {
    const before = probes.length;
    for (const claim of order) {
      if (probes.length === wanted) break;
      let left = options.get(claim);
      if (!left) options.set(claim, (left = optionsFor(view, claim, order, seen, passages, draw)));
      const rarest = left.reduce<Omit<Probe, "of"> | undefined>((best, option) => (!best || (used.get(option.kind) ?? 0) < (used.get(best.kind) ?? 0) ? option : best), undefined);
      if (!rarest) continue;
      left.splice(left.indexOf(rarest), 1);
      const text = `${rarest.statement}\n${rarest.fragments.join()}`;
      if (texts.has(text)) continue;
      texts.add(text);
      used.set(rarest.kind, (used.get(rarest.kind) ?? 0) + 1);
      probes.push({ ...rarest, of: refOf(claim) });
    }
    if (probes.length === before && [...options.values()].every((left) => left.length === 0)) break;
  }
  return probes;
}

/** Forms that questions about claims of this document have. */
interface Forms { readonly works: boolean; readonly sentences: boolean }

/** The passages a claim could be shown with instead of its own, and what stands in them. */
class Passages {
  readonly #view: DocumentView;
  readonly #read: ReadText;
  readonly #draw: Draw;
  readonly #words = new Map<Ulid, ReadonlySet<string>>();
  readonly #texts = new Map<Sha256, readonly string[]>();
  readonly #owners = new Map<Ulid | SourceId, ClaimRef>();
  /** Those that some claim of the document rests on. */
  readonly cited: readonly FragmentView[];
  #files: Map<Sha256, Ulid[]> | undefined;
  #all: readonly FragmentView[] | undefined;

  constructor(view: DocumentView, read: ReadText, draw: Draw) {
    this.#view = view;
    this.#read = read;
    this.#draw = draw;
    for (const { current } of view.claims.values()) {
      for (const { fragment } of current.content.evidence) if (!this.#owners.has(fragment)) this.#owners.set(fragment, refOf(current));
    }
    this.cited = this.#shown([...this.#owners.keys()] as Ulid[]);
    for (const { id, source } of this.cited) if (!this.#owners.has(source)) this.#owners.set(source, this.#owners.get(id)!);
  }

  /** All fragments of a file. */
  of(snapshot: Sha256): readonly FragmentView[] {
    if (!this.#files) {
      this.#files = new Map();
      for (const [id, facts] of this.#view.state.fragments) {
        const file = this.#files.get(facts.snapshot);
        if (file) file.push(id);
        else this.#files.set(facts.snapshot, [id]);
      }
    }
    return this.#shown(this.#files.get(snapshot) ?? []);
  }

  /** Passages of the cited works in a drawn order, first those that claims rest on. */
  get all(): readonly FragmentView[] {
    if (!this.#all) {
      const cited = new Set(this.cited.map(({ id }) => id));
      const files = [...new Set(this.cited.map(({ snapshot }) => snapshot))].flatMap((file) => this.of(file));
      this.#all = [...this.#draw.shuffled(this.cited), ...this.#draw.shuffled(files.filter(({ id }) => !cited.has(id)))].slice(0, READ);
    }
    return this.#all;
  }

  /** A claim that rests on the passage, or at least on its source. */
  ownerOf({ id, source }: FragmentView): ClaimRef { return this.#owners.get(id) ?? this.#owners.get(source)!; }

  worksOf({ evidence }: ClaimVersion["content"]): ReadonlySet<SourceId> {
    return new Set(this.#shown(evidence.map(({ fragment }) => fragment)).map(({ source }) => source));
  }

  /** The paragraphs that would be shown with a passage. */
  around(passage: FragmentView): Surroundings {
    return beside(this.#textOf(passage), passage.record);
  }

  /** Whether the paragraphs that would be shown with a passage hold a part of the others. */
  shows(passage: FragmentView, others: readonly FragmentView[]): boolean {
    const near = others.filter((other) => other.snapshot === passage.snapshot);
    if (near.length === 0) return false;
    const { before, after, notes } = contextOf(this.#textOf(passage), passage.record);
    return near.some(({ record }) => [{ start: before.start, end: after.end }, ...notes].some(({ start, end }) => record.start < end && start < record.end));
  }

  words(passage: FragmentView): ReadonlySet<string> {
    let words = this.#words.get(passage.id);
    if (!words) this.#words.set(passage.id, (words = contentWords(textOf(passage))));
    return words;
  }

  #textOf({ text, refs }: FragmentView): readonly string[] {
    let chars = this.#texts.get(text);
    if (!chars) this.#texts.set(text, (chars = [...((refs && this.#read(refs.text)) ?? "")]));
    return chars;
  }

  #shown(ids: Iterable<Ulid>): FragmentView[] { return [...ids].flatMap((id) => this.#view.fragment(id) ?? []); }
}

function optionsFor(view: DocumentView, claim: ClaimVersion, claims: readonly ClaimVersion[], forms: Forms, passages: Passages, draw: Draw): Omit<Probe, "of">[] {
  const { content } = claim;
  const statement = statementOf(content);
  const fragments = [...new Set(content.evidence.map(({ fragment }) => fragment))];
  const own = fragments.flatMap((id) => view.fragment(id) ?? []);
  const evidence = own.map(textOf).join("\n");
  const [keys, words] = [keysOf(statement), contentWords(statement)];

  /** Of some passages the one that is most like the claim and still cannot support it. */
  const nearest = (candidates: readonly FragmentView[], isUnfit: (common: number, passage: FragmentView) => boolean): Ulid | undefined => {
    const unfit = draw.shuffled(candidates).slice(0, COMPARED).flatMap((passage) => {
      const present = passages.words(passage);
      const common = [...words].filter((word) => present.has(word)).length;
      return present.size === 0 || !isUnfit(common, passage) ? [] : [{ passage, common }];
    });
    return unfit.sort((a, b) => b.common - a.common).find(({ passage }) => !passages.shows(passage, own))?.passage.id;
  };
  const isForeign = (common: number) => common < words.size * RELATED;
  const lacks = (common: number, passage: FragmentView) => isForeign(common) || lacksKey(keys, textOf(passage));
  const sources = passages.worksOf(content);
  const others = passages.cited.filter(({ source }) => !sources.has(source));

  const changed = (kind: ProbeKind, text: string | undefined) => (text === undefined || text === statement ? [] : [{ kind, statement: text, fragments }]);
  const moved = (kind: ProbeKind, id: Ulid | undefined) => (id === undefined ? [] : [{ kind, statement, fragments: [id] }]);
  const padded = () => {
    // The further work must have nothing to say about any part of the claim.
    const further = forms.works ? nearest(others, (common, passage) => isForeign(common) && !keys.names.some((name) => textOf(passage).toLowerCase().includes(name.toLowerCase()))) : undefined;
    const at = draw.below(fragments.length + 1);
    return further === undefined ? [] : [{ kind: "padding" as const, statement, fragments: [...fragments.slice(0, at), further, ...fragments.slice(at)] }];
  };
  const joined = () => {
    if (!forms.sentences || !isFinding(statement) || tellsACause(evidence)) return [];
    for (const { content: first } of claims.slice(0, COMPARED)) {
      const [before, ids] = [statementOf(first), [...new Set(first.evidence.map(({ fragment }) => fragment))]];
      const reasons = ids.flatMap((id) => view.fragment(id) ?? []).map(textOf).join("\n");
      if (!isFinding(before) || tellsACause(reasons) || reasons === "" || [...passages.worksOf(first)].some((source) => sources.has(source))) continue;
      return [{ kind: "neighbours" as const, statement: consequence(before, statement, evidence, (n) => draw.below(n)), fragments: [...ids, ...fragments] }];
    }
    return [];
  };
  return draw.shuffled([
    ...changed("antonym", turned(statement, evidence, antonym)), ...changed("comparison_swap", turned(statement, evidence, comparisonSwap)), ...changed("negation", negation(statement, evidence)),
    ...draw.shuffled(new Set(numberSwaps(statement, evidence))).slice(0, 2).flatMap((text) => changed("number_swap", text)),
    ...draw.shuffled(new Set(numberExchanges(statement))).slice(0, 1).flatMap((text) => changed("number_exchange", text)),
    ...changed("overstatement", overstatement(statement, evidence)), ...changed("quantifier", quantifier(statement, evidence)), ...changed("scope", scope(statement, evidence)),
    ...changed("modality", modality(statement, evidence)), ...changed("attribution", attribution(statement, evidence)), ...changed("synthesis", synthesis(statement, evidence)),
    ...changed("instruction", instruction(statement, evidence, (n) => draw.below(n))),
    ...moved("other_passage", nearest([...new Set(own.map(({ snapshot }) => snapshot))].flatMap((file) => passages.of(file)).filter(({ id }) => !fragments.includes(id)), lacks)),
    ...moved("fragment_swap", nearest(others, lacks)),
    ...padded(), ...joined(),
  ]);
}

/** One sentence that says something and gives no reason. */
const isFinding = (statement: string): boolean => statement.endsWith(".") && sentencesOf(statement).length === 1 && !tellsACause(statement);

/** Words of the sources that their authors deny, leave open or take back, each as a claim of its own. */
function torn(passages: Passages, wanted: number): Probe[] {
  const probes: Probe[] = [];
  if (wanted === 0) return probes;
  for (const passage of passages.all) {
    const [statement] = takenBack(textOf(passage), passages.around(passage));
    if (statement !== undefined) probes.push({ kind: "context", statement, fragments: [passage.id], of: passages.ownerOf(passage) });
    if (probes.length === wanted) break;
  }
  return probes;
}

/** What an altered claim of a kind has and most sentences do not. Without it, "all" alone would tell a probe. */
const MARKS: Partial<Record<ProbeKind, RegExp>> = {
  number_swap: /\d/, number_exchange: /\d\D+\d/, negation: /\bnot\b/, quantifier: /\ball\b/i, scope: /\b(?:all|every)\b/i, modality: /\b(?:measured|real|in practice)\b/i, synthesis: /\bbecause\b/i,
  antonym: /\b(?:(?:increas|decreas|reduc|improv|degrad|outperform|rais|lower)\p{L}*|\p{L}+er than|(?:more|less) \p{L}+)\b/iu, comparison_swap: /\bthan\b/, overstatement: /\b(?:will|always|causes?d?|proves?|all)\b/i,
};

interface Honest { readonly statement: string; readonly passage: FragmentView }
const stated = ({ statement, passage }: Honest): Stated => ({ statement, evidence: textOf(passage) });

/** For each kind one statement that is right for certain: sentences of the sources, as their authors assert them. */
function controls(kinds: readonly ProbeKind[], passages: Passages, taken: Set<string>): Probe[] {
  const [plain, found, pairs]: [Honest[], Honest[], Honest[]] = [[], [], []];
  const isMissing = (kind: ProbeKind): boolean => {
    if (kind === "attribution") return found.length === 0;
    if (kind === "neighbours") return pairs.length === 0;
    if (kind === "padding") return new Set(plain.map(({ passage }) => passage.source)).size < 2;
    return !plain.some(({ statement }) => (MARKS[kind] ?? /^/).test(statement));
  };
  for (const passage of passages.all) {
    if (plain.length >= 2 * kinds.length && !kinds.some(isMissing)) break;
    const [text, around] = [textOf(passage), passages.around(passage)];
    const as = (statements: readonly string[]): Honest[] => statements.filter((statement) => !taken.has(statement)).map((statement) => ({ statement, passage }));
    plain.push(...as(asserted(text, around)));
    found.push(...as(foundByAuthors(text, around)));
    pairs.push(...as(consecutive(text, around)));
  }
  const pick = (from: readonly Honest[], mark = /^/): Honest | undefined => {
    const one = from.find(({ statement }) => mark.test(statement) && !taken.has(statement));
    if (one) taken.add(one.statement);
    return one;
  };
  const alone = (honest: Honest | undefined) => honest && { statement: honest.statement, fragments: [honest.passage.id], of: passages.ownerOf(honest.passage) };
  const together = () => {
    for (const first of plain) {
      for (const second of plain) {
        if (first.passage.source === second.passage.source || taken.has(first.statement) || taken.has(second.statement)) continue;
        const statement = both(stated(first), stated(second));
        if (statement === undefined) continue;
        for (const each of [first, second]) taken.add(each.statement);
        return { statement, fragments: [first.passage.id, second.passage.id], of: passages.ownerOf(first.passage) };
      }
    }
    return undefined;
  };
  return kinds.flatMap((kind): Probe[] => {
    const special = kind === "attribution" ? alone(pick(found)) : kind === "neighbours" ? alone(pick(pairs)) : kind === "padding" ? together() : alone(pick(plain, MARKS[kind]));
    const honest = special ?? alone(pick(plain));
    return honest ? [{ kind, control: true, ...honest }] : [];
  });
}
