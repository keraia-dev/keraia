// SPDX-License-Identifier: AGPL-3.0-only

// From a line of the claim channel to the recorded content of a claim. `verify` repeats this and compares,
// so nothing in the content of a claim has to be believed: it follows from the line, the handles and the texts.

import type { Anchor, CheckCode, CheckReason, ClaimKind, Evidence, Handle, Inline, Span, Ulid } from "@keraia/schema";
import { hashJson } from "../core/index.ts";
import { locate } from "./anchor.ts";
import { type ParsedLine, type ParsedNode, parseLine } from "./cm.ts";
import type { ClaimContent } from "./state.ts";
import { slice, tidy } from "./text.ts";
import { locateValue } from "./value.ts";
import type { DocumentView } from "./view.ts";
import { sentencesIn } from "./whole.ts";

export interface Problem {
  code: CheckCode;
  verdict: "fail" | "inconclusive";
  reason: CheckReason;
  /** One English sentence for the author of the line. Never recorded. */
  detail?: string;
}

export interface Derived {
  content: ClaimContent | null;
  /** Problems of form, handles and order. A line with one of them never becomes a claim. */
  refusals: Problem[];
  /** Why an anchor points nowhere, by evidence. */
  anchors: Map<Ulid, Problem>;
}

const refusal = (code: CheckCode, reason: CheckReason, detail: string): Problem => ({ code, verdict: "fail", reason, detail });

/** `seq` is the position of the claim in the ledger: only what stands before it counts. `newId` names the evidence. */
export function deriveClaim(view: DocumentView, cm: string, seq: number, slot: "heading" | "body", newId: () => Ulid): Derived {
  const parsed = parseLine(cm);
  if (!parsed.ok) return { content: null, refusals: [refusal(parsed.reason === "wrong_handle_kind" ? "D-HANDLE" : "D-KIND", parsed.reason, parsed.detail)], anchors: new Map() };
  const { line } = parsed;
  if (slot === "heading" && line.kind !== "authorial") return { content: null, refusals: [refusal("D-KIND", "wrong_markers", "A section title is plain text without markers.")], anchors: new Map() };

  const refusals = [...(slot === "body" ? sentenceProblems(line) : []), ...handleProblems(view, line, seq), ...frameProblems(line), ...relationProblems(view, line, seq)];
  if (refusals.length > 0) return { content: null, refusals, anchors: new Map() };

  const anchors = new Map<Ulid, Problem>();
  const evidence: Evidence[] = [];
  const ir = line.content.map((node): Inline => {
    if (node.t === "text") return { t: "text", s: node.s };
    const item = bind(view, node, newId(), anchors);
    evidence.push(item);
    return { t: node.t, evidence: item.id };
  });
  const traces = line.traces.map((handle) => targetOf(view, handle));
  const premises = line.premises.map((handle) => targetOf(view, handle));
  const topic = line.kind === "absence" ? topicOf(line) : "";
  return {
    content: {
      kind: line.kind, cm, ir: line.kind === "absence" ? [{ t: "absence", traces, topic }] : ir, evidence,
      ...(premises.length > 0 && { premises }), ...(traces.length > 0 && { traces }),
      line: lineOf(view.document, evidence.map(({ fragment }) => fragment)),
    },
    refusals, anchors,
  };
}

/** Line of versions (spec 9.4): the document and the set of fragments, whatever the wording. */
export const lineOf = (document: string, fragments: readonly Ulid[]) => hashJson([document, [...new Set(fragments)].sort()]);

function targetOf(view: DocumentView, handle: Handle): Ulid {
  const target = view.resolve(handle, Infinity)!.target;
  return target.kind === "fragment" ? target.fragment : target.kind === "search" ? target.trace : (target as { claim: Ulid }).claim;
}

/** The kernel writes the full stop after a topic. */
const topicOf = ({ content }: ParsedLine): string => tidy(content.map((node) => (node.t === "text" ? node.s : "")).join("")).replace(/\.$/, "");

const STOPS = ".!?:;…。！？；：।॥؟۔։";
const ENDS = new RegExp(`[${STOPS}][)\\]]*$`, "u");

/** A line gets one question to the auditor, one signature and one mark. */
const MOST_SENTENCES = 3;

/**
 * Lines are checked one by one and read one after another. So a line is whole: neither can it end in the middle of a
 * sentence or a citation, also in front of a marker, nor can it go on with the one before. A topic is one phrase, because
 * the kernel's sentence goes on around it.
 */
function sentenceProblems(line: ParsedLine): Problem[] {
  const problem = (detail: string) => [refusal("D-KIND", "malformed_line", detail)];
  if (line.kind === "absence") return new RegExp(`[${STOPS}][)\\]]* `, "u").test(topicOf(line)) ? problem("The topic is one phrase, without a full stop, colon or semicolon inside. Statements need a line of their own.") : [];
  // Nothing may stand around a quotation at all.
  if (line.kind === "quote") return [];
  const texts = line.content.map((node) => (node.t === "text" ? tidy(node.s) : null));
  const [first, last] = [texts[0], texts.findLast((text) => text)];
  if (last && !ENDS.test(last)) return problem("A line is a whole sentence. End it with a full stop, behind the last marker or before it.");
  if (last && /(?:^|[^\p{L}])(?:et|refs?|cf|vs)\.$/iu.test(last)) return problem("The line ends in an abbreviation that something has to follow.");
  if (first && /^(?:\p{N}|al(?!\p{L}))/iu.test(first)) return problem("The line begins in the middle of something. Do not begin a sentence with a number in digits.");
  // A name such as "mRNA" or "p-value" may stand in front. Georgian has no capital letters in use.
  if (first && /^(?!\p{Script=Georgian})\p{Ll}{2,}(?![\p{L}\p{M}\p{N}\p{Pc}\p{Pd}'\u2019/])/u.test(first)) return problem("The line begins in the middle of a sentence. Begin it with a capital letter.");
  return sentencesIn([...line.content.map((node) => (node.t === "text" ? node.s : "\ufffc")).join("")]) > MOST_SENTENCES ? problem("A line is one statement, of three sentences at most. Give the others lines of their own.") : [];
}

/**
 * A quotation is verified by its characters alone, and nobody checks what stands around it. "It is untrue that", "Smith"
 * or a mere "not" would turn it round, so nothing stands there but a full stop. The kernel names the source.
 */
function frameProblems({ kind, content }: ParsedLine): Problem[] {
  if (kind !== "quote") return [];
  const at = content.findIndex((node) => node.t === "quote");
  const around = content.map((node, i) => (node.t === "text" && !(i > at && tidy(node.s) === ".") ? tidy(node.s) : "")).filter((words) => words !== "");
  if (around.length === 0) return [];
  return [refusal("D-KIND", "malformed_line", `Nobody checks what stands around a quotation, so a {q} line has only the marker and at most a full stop behind it. Take this out, or paraphrase in a line without {q}: ${around.join(" … ")}`)];
}

const KIND_OF = { e: "fragment", q: "search", c: "claim" } as const;

function handleProblems(view: DocumentView, line: ParsedLine, seq: number): Problem[] {
  const handles = [...line.content.flatMap((node) => (node.t === "text" ? [] : [node.handle])), ...line.traces, ...line.premises];
  return [...new Set(handles)].flatMap((handle) => {
    const found = view.resolve(handle, seq);
    if (!found) return [refusal("D-HANDLE", "unknown_handle", `${handle} was never issued. Use only handles that a tool has shown.`)];
    if (found.target.kind !== KIND_OF[handle[0] as keyof typeof KIND_OF]) return [refusal("D-HANDLE", "wrong_handle_kind", `${handle} does not stand for a ${KIND_OF[handle[0] as keyof typeof KIND_OF]}.`)];
    if (!found.read) return [refusal("D-READ-ORDER", "not_read_before", `${handle} was not shown in this version of the document before the claim. Read the source first.`)];
    const { target } = found;
    const recorded = target.kind === "fragment" ? view.fragment(target.fragment) : target.kind === "search" ? view.state.traces.get(target.trace) : target.kind === "claim" ? view.claims.get(target.claim)?.versions[0] : null;
    return recorded && recorded.seq < seq ? [] : [refusal("D-HANDLE", "unknown_handle", `${handle} stands for a ${target.kind} that is not in the ledger.`)];
  });
}

function relationProblems(view: DocumentView, line: ParsedLine, seq: number): Problem[] {
  const searches = line.traces.flatMap((handle) => {
    const target = view.resolve(handle, seq)?.target;
    const search = target?.kind === "search" ? view.state.traces.get(target.trace)?.data : undefined;
    return search ? [{ handle, web: search.registries.some((name) => name.startsWith("web:")), answered: search.results.length > 0 }] : [];
  });
  const inactive = line.premises.filter((handle) => {
    const target = view.resolve(handle, seq)?.target;
    const claim = target?.kind === "claim" ? view.claims.get(target.claim) : undefined;
    return !claim || claim.slot === "heading" || view.stateAt(claim, seq) !== "active";
  });
  return [
    ...searches.filter(({ web }) => web).map(({ handle }) => refusal("D-KIND", "web_trace", `${handle} is a web search. Absence can only be stated about registries, because a web search does not say what it covers.`)),
    ...searches.filter(({ web, answered }) => !web && !answered).map(({ handle }) => refusal("D-KIND", "missing_trace", `No registry answered the search ${handle}, so it does not show that something is absent. Search again.`)),
    ...inactive.map((handle) => refusal("D-KIND", "inactive_premise", `${handle} is not an active claim of this document, so nothing can be inferred from it.`)),
  ];
}

function bind(view: DocumentView, node: Exclude<ParsedNode, { t: "text" }>, id: Ulid, anchors: Map<Ulid, Problem>): Evidence {
  const target = view.resolve(node.handle, Infinity)!.target as { fragment: Ulid };
  const fragment = view.fragment(target.fragment)!;
  const evidence: Evidence = {
    id, fragment: fragment.id, ...(node.anchor && { anchor: node.anchor }), ...(node.t === "value" && node.within && { within: node.within }),
    relation: node.t === "quote" ? "quotes" : node.t === "value" ? "value" : "supportedBy",
  };
  if (!node.anchor) return evidence;
  const cut: Problem = { code: "D-ANCHOR", verdict: "fail", reason: "cut_sentence" };
  // The record of a registry is no text of the work, so no sentence of it is one of the work.
  if (node.t === "quote" && fragment.facts.access === "metadata") {
    anchors.set(id, cut);
    return evidence;
  }
  if (!fragment.chars) {
    anchors.set(id, { code: "D-ANCHOR", verdict: "inconclusive", reason: "text_unavailable", detail: "The text of this source is not at hand, so nothing can be quoted from it." });
    return evidence;
  }
  const place = node.t === "value" ? locateValue(fragment.chars, fragment.tokens!, node.anchor.exact, node.within) : locate(fragment.chars, node.anchor);
  if (!place.ok) {
    anchors.set(id, { code: "D-ANCHOR", verdict: "fail", reason: place.reason });
    return evidence;
  }
  if (node.t === "quote" && !view.isWhole(fragment, place.span)) {
    anchors.set(id, cut);
    return evidence;
  }
  const { start } = fragment.record;
  const span: Span = { start: start + place.span.start, end: start + place.span.end };
  // The slice of the stored text, not the anchor: the two may differ in whitespace.
  return { ...evidence, span, quote: slice(fragment.chars, place.span.start, place.span.end) };
}

/**
 * Whether recorded words, their place and the anchor contradict each other. With the text at hand the words must be
 * the ones at that place. Without it the place must lie in the fragment and be as long as the words.
 */
export function spanProblem(view: DocumentView, evidence: Evidence, kind: ClaimKind): boolean {
  if (!evidence.anchor) return evidence.span !== undefined || evidence.quote !== undefined;
  const { span, quote, anchor } = evidence;
  const fragment = view.fragment(evidence.fragment);
  if (!fragment || !span) return true;
  const { start, end } = fragment.record;
  if (span.start < start || span.end > end || span.start >= span.end) return true;
  if (quote === undefined || (kind === "quote") !== (evidence.relation === "quotes")) return true;
  const found = fragment.chars && slice(fragment.chars, span.start - start, span.end - start);
  return (found !== undefined && found !== quote) || [...quote].length !== span.end - span.start || quote !== quote.normalize("NFC") || !agrees(tidy(quote), anchor);
}

const agrees = (text: string, anchor: Anchor) => ("exact" in anchor ? text === tidy(anchor.exact) : text.startsWith(tidy(anchor.start)) && text.endsWith(tidy(anchor.end)));
