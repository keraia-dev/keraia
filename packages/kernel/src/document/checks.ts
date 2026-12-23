// SPDX-License-Identifier: AGPL-3.0-only

// The deterministic checks of claims (spec 9.1). Every one is a pure function of the ledger up to the claim, the
// texts at hand and the line itself, so that `verify` can run it again and has to get the same result.
// Where a text is not at hand, the result is `inconclusive` or rests on recorded facts, and never on trust.

import type { Actor, BlobRef, CheckCode, CheckReason, EventData, Evidence, Flag, OwnNumbers, SourceId, Ulid, Verdict } from "@keraia/schema";
import { jcs } from "../core/index.ts";
import { type Problem, deriveClaim, spanProblem } from "./derive.ts";
import { type Finding, isEnglish, lintCitations, lintGlyphs, lintQuotes } from "./lint.ts";
import { type NumberToken, type RecordedNumber, compareNumbers, numberRows, numberTokens, recordedNumbers, unitDiffers } from "./numbers.ts";
import { type Sentence, bareWords, composeSentence, maskTerms } from "./sentence.ts";
import { type ClaimContent, type ClaimVersion, hasEvidence } from "./state.ts";
import { insideWord, slice, tidy } from "./text.ts";
import { firstVerdicts, passagesOf } from "./verdicts.ts";
import type { DocumentView } from "./view.ts";
import { pointsBack } from "./whole.ts";

export type RunMatch = NonNullable<EventData<"check.recorded">["runs"]>[number];
/** Flags that a signature on the numbers of a statement has to name. */
export const OWN_NUMBERS = ["number_typed", "own_data"] as const satisfies OwnNumbers[];

export interface CheckResult {
  code: CheckCode;
  verdict: Verdict;
  reason?: CheckReason;
  detail?: string;
  flags: Flag[];
  inputs: BlobRef[];
  runs?: RunMatch[];
  numbers?: NonNullable<EventData<"check.recorded">["numbers"]>;
}

/** Checks of the form of a claim and of its place in the ledger: they concern the version as it was written, so they never change. */
export const CLAIM_CHECKS = [
  "D-KIND", "D-HANDLE", "D-READ-ORDER", "D-MOVE", "D-QUOTE-LEN", "D-ANCHOR", "D-EVIDENCE-SECTION", "D-NUM", "D-LINT-CITE", "D-LINT-QUOTE", "D-GLYPH",
  "D-NUM-AUTHORIAL", "D-NUM-RUN", "D-ACCESS", "D-SECONDARY", "D-SECTION",
] as const satisfies CheckCode[];
export type ClaimCheck = (typeof CLAIM_CHECKS)[number];

/** Changing the result of a check for any input means a new number here and a new major version of the bundle. */
export const checkAlgorithm = (code: CheckCode): string => `${code}@1`;

type Candidate = Pick<ClaimVersion, "seq" | "author" | "slot" | "content"> & Partial<Pick<ClaimVersion, "claim" | "version">>;

const pass = (code: CheckCode, extra: Partial<CheckResult> = {}): CheckResult => ({ code, verdict: "pass", flags: [], inputs: [], ...extra });
const result = (code: CheckCode, problem: Omit<Problem, "code"> | null, extra: Partial<CheckResult> = {}): CheckResult =>
  problem ? { code, verdict: problem.verdict, reason: problem.reason, ...(problem.detail && { detail: problem.detail }), flags: [], inputs: [], ...extra } : pass(code, extra);
const fail = (reason: CheckReason, detail: string): Omit<Problem, "code"> => ({ verdict: "fail", reason, detail });

/** Runs every check that applies to this kind of claim. */
export function checkClaim(view: DocumentView, claim: Candidate): CheckResult[] {
  const { content, seq, slot } = claim;
  const ids = content.evidence.map(({ id }) => id);
  const derived = deriveClaim(view, content.cm, seq, slot, () => ids.shift() ?? "");
  const refused = (code: CheckCode) => derived.refusals.find((problem) => problem.code === code) ?? null;
  const applies = applicable(content);
  const formed = derived.content !== null && sameContent(derived.content, content);
  const results: CheckResult[] = [
    result("D-KIND", refused("D-KIND") ?? (formed ? null : fail("malformed_line", "The recorded claim is not what its line says."))),
  ];
  if (applies.has("D-HANDLE")) results.push(result("D-HANDLE", refused("D-HANDLE")), result("D-READ-ORDER", refused("D-READ-ORDER")));
  const sentence = composeSentence(content);
  if (hasEvidence(content.kind)) {
    const texts = textsOf(view, content);
    results.push(
      result("D-MOVE", moveProblem(view, claim)),
      result("D-QUOTE-LEN", quoteLengthProblem(view, claim)),
      result("D-ANCHOR", anchorProblem(view, content, derived.anchors), { inputs: texts, flags: content.kind === "quote" && pointsBack(content.evidence[0]?.quote ?? "") ? ["points_back"] : [] }),
      result("D-EVIDENCE-SECTION", sectionProblem(view, content)),
    );
  }
  const unchecked: Flag[] = isEnglish(view.language) ? [] : ["numerals_unchecked"];
  if (applies.has("D-NUM")) results.push(result("D-NUM", numberProblem(view, claim, sentence), { flags: unitDiffers(typedOf(sentence, numbersOf(view, sentence)), evidenceNumbers(view, content, seq)) ? [...unchecked, "unit_differs"] : unchecked }));
  const queries = asked(view, content);
  const lint = (code: CheckCode, sentenceFindings: readonly Finding[], ofQuery: (chars: readonly string[]) => readonly Finding[]) =>
    result(code, findingProblem(sentence.chars, sentenceFindings) ?? queries.map((chars) => findingProblem(chars, ofQuery(chars), "The search that this claim names has it in its query: ")).find((problem) => problem !== null) ?? null);
  const glyphs = sentence.typed.flatMap(({ start, end }) => lintGlyphs(sentence.chars.slice(start, end), view.language).map((finding) => ({ ...finding, start: finding.start + start, end: finding.end + start })));
  results.push(
    lint("D-LINT-CITE", lintCitations(sentence.chars, citedAuthors(view, content), content.kind === "authorial"), (chars) => lintCitations(chars, [])),
    lint("D-LINT-QUOTE", lintQuotes(sentence.chars, view.language), (chars) => lintQuotes(chars, view.language)),
    lint("D-GLYPH", glyphs, (chars) => lintGlyphs(chars, view.language)),
  );
  if (content.kind === "authorial") {
    const digits = numbersOf(view, sentence);
    results.push(result("D-NUM-AUTHORIAL", digits.length > 0 ? fail("digits_present", `A person has to sign the numbers in this statement: ${quoteTokens(sentence, digits)}.`) : null, { flags: digits.length > 0 ? ["digits", ...unchecked] : unchecked }));
    if (digits.length > 0) results.push(numberOrigins(view, seq, sentence, digits));
  }
  if (hasEvidence(content.kind)) results.push(...evidenceFlags(view, content));
  return results;
}

/** Which binding checks a claim must have. `label` treats a missing one as pending, never as passed. */
export function applicable({ kind }: Pick<ClaimContent, "kind">): ReadonlySet<ClaimCheck> {
  const text: ClaimCheck[] = ["D-KIND", "D-LINT-CITE", "D-LINT-QUOTE", "D-GLYPH"];
  const bound: ClaimCheck[] = ["D-HANDLE", "D-READ-ORDER", "D-NUM"];
  if (kind === "authorial") return new Set([...text, "D-NUM-AUTHORIAL"]);
  return new Set(hasEvidence(kind) ? [...text, ...bound, "D-ANCHOR", "D-QUOTE-LEN", "D-EVIDENCE-SECTION", "D-MOVE"] : [...text, ...bound]);
}

/** Without the text of a source its spans cannot be derived again; then only everything else is compared. */
function sameContent(derived: ClaimContent, recorded: ClaimContent): boolean {
  if (derived.evidence.length !== recorded.evidence.length) return false;
  const evidence = derived.evidence.map((item, i): Evidence => {
    const { span, quote } = recorded.evidence[i]!;
    return item.anchor && !item.span ? { ...item, ...(span && { span }), ...(quote !== undefined && { quote }) } : item;
  });
  return jcs({ ...derived, evidence }) === jcs(recorded);
}

const evidenceFragments = (view: DocumentView, content: ClaimContent) => content.evidence.map(({ fragment }) => view.fragment(fragment)!).filter((fragment) => fragment !== null);

function textsOf(view: DocumentView, content: ClaimContent): BlobRef[] {
  const texts = evidenceFragments(view, content).flatMap(({ refs }) => refs?.text ?? []);
  return [...new Map(texts.map((text) => [text.sha256, text])).values()];
}

// ---- anchors and quotations ----

const ANCHOR_HELP: Partial<Record<CheckReason, string>> = {
  anchor_not_found: "is not in the fragment. Copy the words exactly, with the same letters, dashes and symbols; only whitespace may differ.",
  anchor_ambiguous: "occurs more than once in the fragment. Use more words; for a value, add: in \"the words around it\".",
  anchor_too_short: "is too short. An anchor has at least three words or 15 characters.",
  anchor_splits_word: "begins or ends inside a word or a number. Extend it to the whole word.",
  cut_sentence: "is not certainly made of whole sentences of the source. Quote from the beginning of a sentence to its full stop, or paraphrase in a line without {q}. A title in the record of a registry is no sentence, and one behind a page that breaks off, or beside an abbreviation, may be cut.",
  not_a_number: "is not a number. A value marker inserts one number with its unit; to give the words of the source, write a {q} line.",
  incomplete_number: "is only a part of a number in the fragment. Include its sign, magnitude, unit and a preceding < or ≈.",
};

function anchorProblem(view: DocumentView, { evidence, kind }: ClaimContent, failures: ReadonlyMap<Ulid, Problem>): Omit<Problem, "code"> | null {
  let open: Omit<Problem, "code"> | null = null;
  for (const item of evidence) {
    const failure = failures.get(item.id);
    const words = item.anchor && ("exact" in item.anchor ? item.anchor.exact : `${item.anchor.start} … ${item.anchor.end}`);
    if (failure?.verdict === "fail") return fail(failure.reason, `${JSON.stringify(words)} ${ANCHOR_HELP[failure.reason] ?? "does not fit the fragment."}`);
    // Without the text, the recorded words can still contradict their place.
    if (spanProblem(view, item, kind)) return fail("quote_mismatch", "The recorded words, their place and the anchor do not agree.");
    if (failure) open = failure;
  }
  return open;
}

function quoteLengthProblem(view: DocumentView, claim: Candidate): Omit<Problem, "code"> | null {
  const { max_quote_chars: limit, max_quoted_chars_per_source: quota } = view.policy.release;
  for (const { anchor, within, span } of claim.content.evidence) {
    const parts = [anchor, within].flatMap((part) => (part ? Object.values(part) : []));
    const longest = Math.max(0, span ? span.end - span.start : 0, ...parts.map((part) => [...tidy(part)].length));
    if (longest > limit) return fail("quote_too_long", `The quotation or anchor has ${longest} characters; at most ${limit} are allowed. Shorten it or paraphrase.`);
  }
  const closed = new Set(evidenceFragments(view, claim.content).filter(({ facts }) => !facts.redistributable).map(({ source }) => source));
  for (const source of closed) {
    const total = quotedChars(view, source, claim);
    if (total > quota) return fail("source_quota_exceeded", `This document would hold ${total} characters of ${source}, which may not be redistributed; at most ${quota} are allowed. Quote less of it or paraphrase without anchors.`);
  }
  return null;
}

/**
 * How much of a source this history holds after a claim: every version ever recorded counts, because a bundle
 * contains them all, but a passage used twice counts once. An anchor that has no place counts as it was typed:
 * it may be the words of the source all the same.
 */
function quotedChars(view: DocumentView, source: SourceId, claim: Candidate): number {
  const earlier = [...view.claims.values()].flatMap(({ versions }) => versions).filter(({ seq }) => seq < claim.seq);
  const spans = new Map<string, [number, number][]>();
  const typed = new Set<string>();
  for (const { content } of [...earlier, claim]) {
    for (const { fragment, span, anchor, within } of content.evidence) {
      const place = view.fragment(fragment);
      if (!place || place.source !== source) continue;
      if (span) spans.set(place.text, [...(spans.get(place.text) ?? []), [span.start, span.end]]);
      for (const words of [span ? undefined : anchor, within]) for (const part of Object.values(words ?? {})) typed.add(tidy(part));
    }
  }
  let total = 0;
  for (const part of typed) total += [...part].length;
  for (const list of spans.values()) {
    let reached = 0;
    for (const [start, end] of list.sort((a, b) => a[0] - b[0])) {
      total += Math.max(0, end - Math.max(start, reached));
      reached = Math.max(reached, end);
    }
  }
  return total;
}

const sectionProblem = (view: DocumentView, content: ClaimContent) =>
  evidenceFragments(view, content).some(({ record }) => record.section?.kind === "references") ? fail("reference_list", "The fragment belongs to the reference list of the source, which proves nothing. Read the cited work itself.") : null;

// ---- numbers ----

/** The numbers of a sentence, inserted ones included, after the terms of the glossary are taken out. */
const numbersOf = (view: DocumentView, sentence: Sentence): NumberToken[] => numberTokens(maskTerms(sentence.chars, view.glossary));

const quoteTokens = (sentence: Sentence, tokens: readonly NumberToken[]) => tokens.map(({ start, to }) => JSON.stringify(slice(sentence.chars, start, to))).join(", ");

/** What lies inside an inserted value is a slice of the source, however a reader groups it. */
const typedOf = ({ values }: Sentence, tokens: readonly NumberToken[]) => tokens.filter(({ from, to }) => !values.some(({ start, end }) => start <= from && to <= end));

function numberProblem(view: DocumentView, claim: Candidate, sentence: Sentence): Omit<Problem, "code"> | null {
  const joined = sentence.values.find(({ start, end }) => insideWord(sentence.chars, start) || insideWord(sentence.chars, end));
  if (joined) return fail("joined_number", `The text around the inserted value ${JSON.stringify(slice(sentence.chars, joined.start, joined.end))} changes it. Leave a space on both sides, and no sign, digit, magnitude or unit next to it.`);
  const tokens = numbersOf(view, sentence);
  const rows = numberRows(sentence.chars, tokens);
  const [problem] = compareNumbers(typedOf(sentence, [...tokens, ...rows]), evidenceNumbers(view, claim.content, claim.seq));
  if (!problem) return null;
  const token = quoteTokens(sentence, [problem.token]);
  const where = claim.content.kind === "inference" ? "the evidence of the premises" : claim.content.kind === "absence" ? "the queries of the named searches" : "the cited fragments";
  if (rows.includes(problem.token)) return fail("joined_number", `${token} reads as one number, and ${where} do not have it like that. Put a word between two numbers, or insert what the source says with [[e:… = "number"]].`);
  return problem.reason === "unit_conflict"
    ? fail("unit_conflict", `${token} stands in ${where} only with another unit.`)
    : fail("number_missing", `${token} is not in ${where}. Copy numbers as they are written there, or insert them with [[e:… = "number"]].`);
}

/** The numbers a claim may use: those of its own fragments, of the fragments of its premises, or of the queries. */
export function evidenceNumbers(view: DocumentView, content: ClaimContent, seq: number, done = new Set<ClaimVersion>()): RecordedNumber[] {
  if (content.kind === "absence") return (content.traces ?? []).flatMap((trace) => recordedNumbers([...(view.state.traces.get(trace)?.data.query ?? "")]));
  const own = evidenceFragments(view, content).flatMap(({ record }) => record.numbers);
  const inherited = (content.premises ?? []).flatMap((premise) => {
    const claim = view.claims.get(premise);
    const version = claim && view.versionAt(claim, seq);
    // Lines may share their premises, layer upon layer: each premise is read once.
    if (!version || done.has(version)) return [];
    done.add(version);
    return evidenceNumbers(view, version.content, version.seq, done);
  });
  return [...own, ...inherited];
}

/** What is known of a number, the most urgent for the person who signs it first. */
const ORIGINS = [...OWN_NUMBERS, "number_not_in_run", "number_in_run"] as const;

/**
 * Where the numbers of an authorial statement come from: a hint for the person who signs. One that the agent had typed before
 * any command printed it is no result, and neither is one computed when `work/` held nothing but what the agent had made.
 * A simulation has both in good faith, so nothing is refused. The folder belongs to the project, and so do its traces.
 */
function numberOrigins(view: DocumentView, seq: number, sentence: Sentence, tokens: readonly NumberToken[]): CheckResult {
  const { runs, commands, work, unlisted } = view.state;
  let isComplete = true;
  const placeIn = (blob: BlobRef | null, number: string): number | undefined => {
    const numbers = blob && view.workNumbers(blob);
    if (numbers === undefined) isComplete = false;
    return numbers?.get(number);
  };
  const versions = [...work.files.values()].flatMap((all) => all.map((version, i) => ({ ...version, old: all[i - 1]?.blob ?? null })));
  const typed = [...commands.map(({ seq, data }) => ({ seq, blob: data.command, old: null })), ...versions.filter(({ by }) => by === "ws_write" || by === "ws_edit")];
  const isTyped = (number: string, run: number) => typed.some(({ seq, blob, old }) => seq < run && placeIn(blob, number) !== undefined && placeIn(old, number) === undefined);
  // Nobody knows who has made such a file. Without one everything was the agent's.
  const hadGuest = (run: number) => unlisted < run || versions.some(({ seq, by, blob }) => seq < run && by === "unknown" && blob !== null);

  const matches: RunMatch[] = [];
  const found = new Map(tokens.map(({ text }) => [text, [] as number[]]));
  for (const run of runs) {
    if (run.seq >= seq || !view.has(run)) continue;
    for (const blob of [run.data.stdout, ...run.data.changed.flatMap(({ after }) => (after ? [after] : []))]) {
      const places = [...found].flatMap(([number, at]) => { const place = placeIn(blob, number); return place === undefined ? [] : (at.push(run.seq), [place]); });
      if (places.length > 0) matches.push({ exec: run.data.run, blob: blob.sha256, offset: Math.min(...places) });
    }
  }
  const originOf = (number: string, at: readonly number[]): (typeof ORIGINS)[number] =>
    at.length === 0 ? "number_not_in_run" : isTyped(number, at[0]!) ? "number_typed" : at.some(hadGuest) ? "number_in_run" : "own_data";
  const numbers = [...found].map(([number, at]) => ({ number, origin: originOf(number, at) }));
  if (!isComplete) return result("D-NUM-RUN", { verdict: "inconclusive", reason: "text_unavailable" });
  const reason = ORIGINS.find((origin) => numbers.some((number) => number.origin === origin))!;
  const told = quoteTokens(sentence, tokens.filter(({ text }) => numbers.some(({ number, origin }) => number === text && origin === reason)));
  const detail = reason === "number_typed" ? `You had typed ${told} before any command printed it, so no command vouches for it. The person who signs is told so.`
    : reason === "own_data" ? `When a command printed ${told}, nothing in work/ had come from anybody but you, so its data are your own. The person who signs is told so.` : undefined;
  return result("D-NUM-RUN", { verdict: "fail", reason, ...(detail && { detail }) }, {
    flags: OWN_NUMBERS.filter((own) => numbers.some(({ origin }) => origin === own)), numbers, ...(matches.length > 0 && { runs: matches }),
  });
}

// ---- linters ----

function findingProblem(chars: readonly string[], findings: readonly Finding[], where = ""): Omit<Problem, "code"> | null {
  const [first] = findings;
  if (!first) return null;
  const shown = JSON.stringify(slice(chars, first.start, first.end)).replaceAll(/[^ -~]/gu, (c) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`);
  return fail(first.reason, `${where}${shown} at character ${first.start + 1}: ${LINT_HELP[first.reason] ?? "not allowed"}.`);
}

/** What the agent typed into the searches of a claim of absence. It stands in the text between the kernel's quotation marks; phrases in straight ones are part of a query. */
const asked = (view: DocumentView, { traces = [] }: ClaimContent): string[][] =>
  traces.flatMap((id) => view.state.traces.get(id)?.data ?? []).flatMap(({ query, filters }) => [query.replaceAll(/(?<=^|[\s(+-])"([^"]+)"(?=$|[\s)])/gu, " $1 "), ...Object.entries(filters).map(([name, value]) => `${name}: ${value}`)]).map((text) => [...text]);

const LINT_HELP: Partial<Record<CheckReason, string>> = {
  citation_like: "this looks like a citation, an identifier or an address. Cite only with markers [[e:…]]",
  foreign_author: "only authors of a work that this claim cites may be named",
  unbalanced_bracket: "this bracket has no partner in the same line",
  quotation_mark: "quotation marks, and signs that set words off like them, are not allowed. To give the words of the source, write a {q} line with an anchor",
  stray_apostrophe: "an apostrophe is allowed only inside a word or after a final s",
  status_glyph: "this looks like a mark of the kernel, which only the kernel writes. Say it in other words",
  control_character: "invisible and control characters are not allowed, and neither is a narrow space inside a word",
  unsupported_character: "this character is not allowed. Write plain letters and digits, in an English text only Latin ones",
  mixed_scripts: "one word mixes letters of two alphabets",
};

const citedAuthors = (view: DocumentView, content: ClaimContent) => evidenceFragments(view, content).flatMap(({ source }) => view.source(source).authors);

// ---- allowed moves (spec 9.4) ----

/** What the model wrote and the checker had rejected before `seq`, with the number of negative verdicts. */
const rejections = (view: DocumentView, seq: number): { content: ClaimContent; count: number }[] =>
  [...view.claims.values()].flatMap(({ versions }) => versions).filter(({ content, author }) => content.kind === "paraphrase" && !isHuman(author)).flatMap((version) => {
    const verdicts = firstVerdicts(view.checksOf(version, "M-SUPPORT-CHECK").filter((event) => event.seq < seq));
    const count = [...verdicts.values()].filter(({ data }) => data.verdict === "fail").length;
    return count > 0 ? [{ content: version.content, count }] : [];
  });

/** Attempts of a line: its own negative verdicts, and the most that any line on a part of its passages has. */
export function attemptsOn(view: DocumentView, fragments: Iterable<Ulid>, seq = Infinity, rejected = rejections(view, seq)): { own: number; total: number } {
  const lines = new Map<string, { passages: ReadonlySet<string>; count: number }>();
  for (const { content, count } of rejected) {
    const passages = passagesOf(view, content.evidence.map(({ fragment }) => fragment));
    const key = [...passages].sort().join();
    lines.set(key, { passages, count: count + (lines.get(key)?.count ?? 0) });
  }
  const wanted = passagesOf(view, fragments);
  const smaller = [...lines.values()].filter(({ passages }) => isPart(passages, wanted)).sort((a, b) => a.passages.size - b.passages.size);
  const totals: { passages: ReadonlySet<string>; total: number }[] = [];
  let own = 0;
  for (const { passages, count } of smaller) {
    const inherited = Math.max(0, ...totals.filter((line) => line.passages.size < passages.size && isPart(line.passages, passages)).map(({ total }) => total));
    totals.push({ passages, total: count + inherited });
    if (passages.size === wanted.size) own = count;
  }
  return { own, total: Math.max(0, ...totals.map(({ total }) => total)) };
}

const isPart = (part: ReadonlySet<string>, whole: ReadonlySet<string>) => [...part].every((passage) => whole.has(passage));
const isHuman = ({ kind }: Actor) => kind === "human";

/** Holds back a model that rewords a statement until the checker gives in. A person is not bound by it. */
function moveProblem(view: DocumentView, { content, author, seq }: Candidate): Omit<Problem, "code"> | null {
  if (content.kind !== "paraphrase" || isHuman(author)) return null;
  const rejected = rejections(view, seq);
  const { own, total } = attemptsOn(view, content.evidence.map(({ fragment }) => fragment), seq, rejected);
  // On one passage after another the checker errs some day, so the same words are counted whatever they rested on.
  const words = bareWords(content);
  const repeated = rejected.filter((other) => bareWords(other.content) === words).reduce((sum, { count }) => sum + count, 0);
  if (Math.max(total, repeated) >= view.policy.support.max_attempts_per_line) return fail("attempts_exhausted", `The checker has rejected ${total >= repeated ? "paraphrases of this evidence" : "this statement on other evidence"} as often as the policy allows. Quote the evidence with {q}, retract the claim, or escalate.`);
  return own > 0 ? fail("move_not_allowed", "The checker has rejected a paraphrase of the same evidence. Retract it, quote it with {q}, bind other fragments, or escalate; another wording of the same evidence is not accepted.") : null;
}

// ---- flags ----

function evidenceFlags(view: DocumentView, content: ClaimContent): CheckResult[] {
  const fragments = evidenceFragments(view, content);
  const flagged = (flag: "secondary_citation" | "intro_or_related") => fragments.some(({ record }) => record.flags.includes(flag));
  const access = fragments.map(({ facts }) => facts.access);
  const poor = access.includes("metadata") ? "metadata_only" : access.includes("abstract") && !view.policy.support.allow_abstract_support ? "abstract_only" : null;
  return [
    result("D-ACCESS", poor && { verdict: "inconclusive", reason: poor }),
    result("D-SECONDARY", flagged("secondary_citation") ? { verdict: "fail", reason: "secondary_citation" } : null),
    result("D-SECTION", flagged("intro_or_related") ? { verdict: "fail", reason: "intro_or_related" } : null),
  ];
}
