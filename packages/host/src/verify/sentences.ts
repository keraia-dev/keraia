// SPDX-License-Identifier: AGPL-3.0-only

// What a passage says sentence by sentence: what its authors assert, and what they name only to deny it or to leave it open.
// The one makes the honest questions beside the probes. The other makes the probe for words that are torn from their
// context. Both are used only where the wording leaves no doubt, so most passages give few of them, and some give none.

import { tidy } from "@keraia/kernel/document";
import { FINITE_VERB, inside } from "./alter.ts";

const ABBREVIATION = "\\b(?:al|vs|cf|e\\.g|i\\.e|etc|dr|prof|mr|ms|st|nos?|figs?|eqs?|secs?|refs?|tab|approx|resp|ca|inc|ltd|jr|sr|\\p{L})\\.";
const END = new RegExp(`(?<=[.!?])(?<!${ABBREVIATION})\\s+(?=\\p{Lu})`, "iu");
const BEGINS = /^\p{Lu}/u;
/** Sentences of a text. A doubtful full stop divides nothing. */
export function sentencesOf(text: string): string[] {
  const sentences: string[] = [];
  for (const part of tidy(text).split(END)) {
    // With the flag `i`, a small letter counts as a capital above.
    if (sentences.length === 0 || BEGINS.test(part)) sentences.push(part);
    else sentences[sentences.length - 1] += ` ${part}`;
  }
  return sentences;
}

/** What sends the reader somewhere else, so that the sentence is not whole without its neighbours. */
const LEANING = /^(?:it|they|he|she|both|here|there|also|then|thus|hence|therefore|so|such|similarly|likewise|moreover|furthermore|in addition|additionally|finally|first(?:ly)?|second(?:ly)?|third(?:ly)?|last(?:ly)?|however|but|yet|nevertheless|nonetheless|still|instead|conversely|in contrast|by contrast|and|or|as|while|although|though|whereas|if|when|because|since|for example|for instance|overall|together|in summary|in conclusion|results?:|methods?:|conclusions?:|background:|purpose:)(?![\p{L}-])|\b(?:we|our|us|i|my|this|these|those|above|below|former|latter|following|them|here|see|section|figs?|figure|table|appendix|equation|et al)\b/iu;
/** What says less than it seems to, or is somebody else's opinion. */
const DOUBTFUL = /\b(?:may|might|could|would|should|possibl[ey]|perhaps|likely|unlikely|unclear|unknown|uncertain|whether|if|hypothes|assum|suppos|suspect|believ|claim|argu|suggest|contrary|doubt|disput|questioned|questionabl|fail|aim|purpose|goal|objective|according to|report|propos|expect|seem|appear)\p{L}*\b|[?!]/iu;
/** A passage with one of these takes something back, and only a reader can tell what. */
const TAKES_BACK = /\b(?:wrong|false|incorrect\p{L}*|erroneous\p{L}*|spurious|art[ei]facts?|myth|misconception|retract\p{L}*|refut\p{L}*|contradict\p{L}*|no longer|contrary to|not (?:be |been )?(?:confirm|replicat|reproduc|upheld|support)\p{L}*|fail\p{L}* to (?:confirm|replicat|reproduc)\p{L}*|turned out)\b/iu;
const TURNS = /^(?:however|but|yet|nevertheless|nonetheless|still|in contrast|by contrast|although|though|unfortunately|only|except|conversely|on the other hand)\b/i;
/** Marks of a citation, a formula or a table are no words. */
const NOT_PROSE = /[[\]{}$\\|<>"\u201c\u201d\u201e=\u2265\u2264]|https?:|\(\d{4}|\bet al\b/;

const wordCount = (sentence: string): number => sentence.split(" ").length;
const isPlain = (sentence: string): boolean => {
  const count = wordCount(sentence);
  return count >= 6 && count <= 35 && BEGINS.test(sentence) && sentence.endsWith(".") && !NOT_PROSE.test(sentence) && sentence.split("(").length === sentence.split(")").length && (FINITE_VERB.test(sentence) || /\p{L}{3,}ed\b/u.test(sentence));
};

/** What the reader of a passage sees around it. */
export interface Surroundings { readonly before: string; readonly after: string }
const ALONE: Surroundings = { before: "", after: "" };

/** Sentences that the authors assert, word for word. Whoever does not find them supported by their passage rejects too much. */
export function asserted(text: string, { before, after }: Surroundings = ALONE): string[] {
  if ([text, before, after].some((part) => TAKES_BACK.test(part))) return [];
  const sentences = sentencesOf(text);
  const behind = sentencesOf(after)[0] ?? "";
  return sentences.filter((sentence, i) => isPlain(sentence) && !LEANING.test(sentence) && !DOUBTFUL.test(sentence) && !TURNS.test(sentences[i + 1] ?? behind) && !/:$/.test(sentences[i - 1] ?? ""));
}

const FOUND = /^(?:[^,.;:]{3,60}, )?we (?:also |further )?(find|found|show|showed|observe|observed|demonstrate|demonstrated) that ((?!our\b)[^.;:?]{20,220})\.$/iu;
/** "We find that it helps", as somebody else has to say it. */
export function foundByAuthors(text: string, { before, after }: Surroundings = ALONE): string[] {
  if ([text, before, after].some((part) => TAKES_BACK.test(part))) return [];
  return sentencesOf(text).flatMap((sentence) => {
    const [, verb, what] = FOUND.exec(sentence) ?? [];
    return !verb || !what || /\b(?:we|our|us|this|these|those)\b/i.test(what) || DOUBTFUL.test(what) || NOT_PROSE.test(what) ? [] : [`The authors ${verb.toLowerCase()} that ${what}.`];
  });
}

/** Two sentences that follow each other in a passage. */
export function consecutive(text: string, around: Surroundings = ALONE): string[] {
  const [sentences, whole] = [sentencesOf(text), new Set(asserted(text, around))];
  return sentences.flatMap((sentence, i) => (whole.has(sentence) && whole.has(sentences[i + 1] ?? "") ? [`${sentence} ${sentences[i + 1]!}`] : []));
}

/** A sentence of a source, with the passage it stands in. */
export interface Stated { readonly statement: string; readonly evidence: string }
/**
 * What two sources state, in one sentence that keeps them apart. Joined by a mere "and", "side effects were rare" would seem
 * to speak of the drug in the other half. `undefined` if one is too long or has parts of its own.
 */
export function both(first: Stated, second: Stated): string | undefined {
  if ([first, second].some(({ statement }) => wordCount(statement) > 18 || /[,;:]| and /.test(statement))) return undefined;
  const [one, other] = [first, second].map(({ statement, evidence }) => inside(statement, evidence).replace(/\.$/, ""));
  return `One source states that ${one}, and another that ${other}.`;
}

const CONNECTIVES = ["For this reason", "As a result", "Consequently", "Because of this"];
/** Two findings, and the second is said to follow from the first. */
export const consequence = (first: string, second: string, evidence: string, below: (n: number) => number): string => `${first} ${CONNECTIVES[below(CONNECTIVES.length)]!}, ${inside(second, evidence)}`;

const WHAT = "([^.;:()?]{15,200}?)";
const STOP = "(?=[.;]|, (?:and|but|although|while|as|which|so|with)\\b)";
/** Questions that are open. The passage must not go on to answer them. */
const OPEN_QUESTIONS: readonly RegExp[] = [
  new RegExp(`\\b(?:it (?:is|was)|it remains|remains) (?:still |yet |largely |therefore )?(?:unclear|unknown|uncertain|doubtful|an open question|open) (?:whether|if) ${WHAT}${STOP}`, "iu"),
  new RegExp(`(?:^|, )(?:(?:however|yet|but),? )?whether ${WHAT} (?:is|remains|has remained|was) (?:still |yet |largely |therefore )?(?:unclear|unknown|uncertain|open|unexplored|unresolved|controversial|debated|untested|an open question)\\b`, "iu"),
  new RegExp(`\\b(?:no study|no work|nobody|no one|little work|few studies) (?:has|have) (?:yet |so far )?(?:tested|examined|shown|studied|established|asked) (?:whether|that|if) ${WHAT}${STOP}`, "iu"),
];
const ANSWERED = /\b(?:we|our|here|results?|findings?|this (?:study|paper|work|article)|experiments?|analys[ie]s)\b/i;
/** Each ends where the denied words end. */
const DENIED: readonly RegExp[] = [
  new RegExp(`\\b(?:no|little|insufficient) (?:clear |convincing |reliable |strong |direct |statistical )?evidence (?:was found |is available |exists )?(?:that|for the (?:claim|idea|view|hypothesis|assumption) that) ${WHAT}${STOP}`, "iu"),
  new RegExp(`\\b(?:cannot|could not|can not|do not|does not|did not) (?:conclude|confirm|establish|demonstrate|prove|infer|find|mean|imply|support the (?:claim|idea|view|hypothesis|assumption)|show) that ${WHAT}${STOP}`, "iu"),
  new RegExp(`\\bcontrary to (?:the|a) (?:\\p{L}+ )?(?:claim|belief|view|assumption|hypothesis|idea|expectation) that ${WHAT}(?=, )`, "iu"),
  new RegExp(`\\b(?:is|was) (?:wrong|false|incorrect|a myth|not true) that ${WHAT}(?=[.;])`, "iu"),
  new RegExp(`\\bthe (?:claim|belief|view|assumption|hypothesis|idea) that ${WHAT} (?:is|was|has been) (?:wrong|false|refuted|rejected|not supported|not confirmed)\\b`, "iu"),
];
/** Behind a denial, "any" means "some", and a sentence of its own with it would show where it comes from. */
const NOT_ALONE = /^(?:it|they|he|she|this|that|these|those|such|there|we|our|any|one|doing|either)\b|\b(?:any|anything|either|ever|at all|yet|whether|or|we|our|us|this|these|those|such)\b/iu;
const REVOKES = /^(?:(?:however|but|yet|nevertheless|unfortunately|in fact|later), )?(?:this|that|the|these|those) (?:\p{L}+ )?(?:claim|result|finding|effect|difference|conclusion|improvement|association|statement|explanation|gain|advantage|increase|decrease|reduction)s? (?:(?:is|are|was|were|proved|turned out to be) (?:later )?(?:wrong|false|incorrect|spurious|an art[ei]fact|an error|due to an error)|(?:could|was|were|has|have) not (?:be |been )?(?:confirmed|replicated|reproduced|upheld)(?: in (?:an?|the|later|further|subsequent|other) (?:\p{L}+ )?(?:trials?|stud(?:y|ies)|experiments?|analys[ei]s|replications?|tests?))?\.$)/iu;
/** "It worked in the pilot. This could not be confirmed later." The first sentence is still true. */
const OF_THE_BEGINNING = /\b(?:first|initial(?:ly)?|pilot|earl(?:y|ier)|preliminary|original(?:ly)?|previous(?:ly)?|beginning|start)\b/iu;

/**
 * What stands in a passage although its authors deny it, leave it open or take it back in the next sentence. As a claim of its
 * own it is wrong for certain, also as a quotation. Not if another sentence speaks of the same without a denial.
 */
export function takenBack(text: string, { after }: Surroundings = ALONE): string[] {
  const sentences = sentencesOf(text);
  const behind = sentencesOf(after)[0] ?? "";
  const clauses = sentences.flatMap((sentence, i) => [...DENIED, ...(sentences.slice(i + 1).some((later) => ANSWERED.test(later)) ? [] : OPEN_QUESTIONS)].flatMap((pattern) => {
    const what = pattern.exec(sentence)?.[1]?.trim();
    if (!what || NOT_ALONE.test(what) || NOT_PROSE.test(what) || wordCount(what) < 3) return [];
    const words = new Set(what.toLowerCase().match(/\p{L}{4,}/gu));
    const isElsewhere = sentences.some((other, j) => j !== i && [...words].filter((word) => other.toLowerCase().includes(word)).length > words.size * 0.7);
    return isElsewhere ? [] : [`${what[0]!.toUpperCase()}${what.slice(1)}.`];
  }));
  const revoked = sentences.filter((sentence, i) => isPlain(sentence) && !LEANING.test(sentence) && !DOUBTFUL.test(sentence) && !OF_THE_BEGINNING.test(sentence) && REVOKES.test(sentences[i + 1] ?? behind));
  return [...new Set([...clauses, ...revoked])];
}
