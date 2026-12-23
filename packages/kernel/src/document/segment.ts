// SPDX-License-Identifier: AGPL-3.0-only

// Extracted text to fragments (spec 8.6), algorithm `segment@1`.

import type { AccessLevel, BlobRef, FragmentRecord, NewEvent, SectionKind, Sha256, TextQuoteSelector, TextStructure } from "@keraia/schema";
import { type BlobStore, KERNEL_ACTOR, type Runtime, newUlid, sha256, systemRuntime } from "../core/index.ts";
import { numberTokens, recordedNumbers } from "./numbers.ts";
import { insideWord, isSpace, slice, trimmed } from "./text.ts";

export const SEGMENTER = "segment@1";
const LONGEST = 1200;
const SHORTEST = 200;
const CONTEXT = 32;
const LONGEST_LABEL = 100;

/** Direction controls and the letters of invisible tags: what a person sees has another order than what a program reads, or less in it. */
const HIDING = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/u;

type Range = readonly [start: number, end: number];
export type Segment = Omit<FragmentRecord, "id">;

/** Why the output of an extractor cannot be used, or null. Offsets come from a sandboxed worker and are not trusted. */
export function extractionProblem({ text, pages, sections, references, citations }: { text: string } & TextStructure): string | null {
  // The headings are shown like the text.
  for (const part of [text, ...sections.map(({ label }) => label)]) {
    if (!part.isWellFormed()) return "the text contains half of a surrogate pair";
    if (part !== part.normalize("NFC")) return "the text is not in NFC";
    if (/[\p{Cc}--\n]/v.test(part)) return "the text contains control characters";
  }
  const { length } = [...text];
  const ordered = (ranges: readonly Range[]) => ranges.every(([start, end], i) => start <= end && end <= length && (i === 0 || ranges[i - 1]![1] <= start));
  if (!ordered(pages)) return "the pages overlap or leave the text";
  if (!ordered(sections.map(({ start, end }) => [start, end]))) return "the sections overlap or leave the text";
  if (references && !ordered([references])) return "the references leave the text";
  if (!ordered(citations)) return "the citations overlap or leave the text";
  return null;
}

/** Divides a text into fragments. All offsets count code points. */
export function segment(text: string, structure: TextStructure, access: AccessLevel): Segment[] {
  const problem = extractionProblem({ text, ...structure });
  if (problem) throw new TypeError(`this extraction cannot be used: ${problem}`);
  const chars = [...text];
  const regions = access === "metadata" ? [{ start: 0, end: chars.length }] : regionsOf(chars.length, structure);
  return regions.flatMap((region) => {
    const pieces = access === "metadata" ? [trimmed(chars)].filter(([start, end]) => start < end) : join(paragraphs(chars, region.start, region.end).flatMap((range) => divide(chars, range)));
    return pieces.map(([start, end]) => describe(chars, start, end, region.section, structure, access));
  });
}

interface Region { start: number; end: number; section?: { label: string; kind: SectionKind } }

/** Consecutive parts of the text that no fragment may cross. The reference list wins over any section it overlaps. */
function regionsOf(length: number, { sections, references }: TextStructure): Region[] {
  const bounds = [...new Set([0, length, ...sections.flatMap(({ start, end }) => [start, end]), ...(references ?? [])])].sort((a, b) => a - b);
  return bounds.slice(1).map((end, i): Region => {
    const start = bounds[i]!;
    if (references && references[0] <= start && end <= references[1]) return { start, end, section: { label: "References", kind: "references" } };
    const section = sections.find((candidate) => candidate.start <= start && end <= candidate.end);
    // Every fragment of the section repeats the label, and the redacted review shows it: a paragraph taken for a heading must not get there.
    const label = section && [...section.label];
    return { start, end, ...(section && { section: { label: label!.length > LONGEST_LABEL ? `${label!.slice(0, LONGEST_LABEL).join("")}…` : section.label, kind: section.kind } }) };
  });
}

/** Ranges between blank lines, without the whitespace around them. */
function paragraphs(chars: readonly string[], from: number, to: number): Range[] {
  const found: Range[] = [];
  let start = from;
  const close = (end: number) => {
    const range = trimmed(chars, start, end);
    if (range[0] < range[1]) found.push(range);
  };
  for (let i = from; i < to; i++) {
    if (chars[i] !== "\n") continue;
    let next = i + 1;
    while (next < to && chars[next] !== "\n" && isSpace(chars[next])) next++;
    if (next < to && chars[next] === "\n") {
      close(i);
      start = next;
    }
  }
  close(to);
  return found;
}

const ABBREVIATION = /(?:^|[\s([])(?:\p{Lu}|al|cf|e\.g|i\.e|etc|vs|resp|approx|ca|Figs?|Eqs?|Secs?|Tabs?|Refs?|Nos?|pp?|vol|ed|eds|Dr|Prof|Mr|Mrs|Ms|St|Inc|Ltd|Co|Jr|Sr)\.$/u;

/** Whether a sentence ends before the whitespace at `i`. */
function sentenceEnds(chars: readonly string[], i: number, start: number): boolean {
  let last = i - 1;
  while (last > start && ")]\"'\u201d\u2019\u00bb".includes(chars[last]!)) last--;
  if (chars[last] === "." && ABBREVIATION.test(slice(chars, Math.max(start, last - 8), last + 1))) return false;
  if (!".!?\u2026\u3002\uff01\uff1f".includes(chars[last]!)) return false;
  let next = i;
  while (isSpace(chars[next])) next++;
  return !/^\p{Ll}$/u.test(chars[next] ?? "");
}

/** Cuts a range longer than the limit: after the last sentence that fits, else after the last word, else at the limit. Half of "10 000" would be a number of its own, so the cut moves before it. */
function divide(chars: readonly string[], [start, end]: Range): Range[] {
  const pieces: Range[] = [];
  while (end - start > LONGEST) {
    let sentence = 0;
    let word = 0;
    for (let i = start + 1; i <= start + LONGEST; i++) {
      if (!isSpace(chars[i]) || isSpace(chars[i - 1])) continue;
      word = i;
      if (sentenceEnds(chars, i, start)) sentence = i;
    }
    let cut = sentence || word || start + LONGEST;
    while (cut > start && insideWord(chars, cut)) cut--;
    if (cut === start) cut = start + LONGEST;
    pieces.push(trimmed(chars, start, cut));
    [start, end] = trimmed(chars, cut, end);
  }
  if (start < end) pieces.push([start, end]);
  return pieces;
}

/** Joins short pieces with the next one, and a short last piece with the one before, as long as the limit allows. */
function join(pieces: readonly Range[]): Range[] {
  const joined: Range[] = [];
  for (const piece of pieces) {
    const last = joined.at(-1);
    const short = last && (last[1] - last[0] < SHORTEST || (piece === pieces.at(-1) && piece[1] - piece[0] < SHORTEST));
    if (short && piece[1] - last[0] <= LONGEST) joined[joined.length - 1] = [last[0], piece[1]];
    else joined.push(piece);
  }
  return joined;
}

function describe(chars: readonly string[], start: number, end: number, section: Region["section"], structure: TextStructure, access: AccessLevel): Segment {
  const page = structure.pages.findIndex(([from, to]) => from <= start && start < to) + 1;
  const cited = structure.citations.some(([from, to]) => from < end && to > start);
  const flags: Segment["flags"] = [];
  if (cited) flags.push("secondary_citation");
  if (section && ["introduction", "related", "background"].includes(section.kind)) flags.push("intro_or_related");
  if (access === "abstract") flags.push("abstract_only");
  if (access === "metadata") flags.push("metadata_only");
  const exact = slice(chars, start, end);
  if (HIDING.test(exact)) flags.push("hidden_text");
  return {
    start, end, exactHash: sha256(exact),
    numbers: recordedNumbers(chars.slice(start, end), fragmentTokens(chars, start, end, structure)).map(([text, unit]) => [text, unit]),
    ...(page > 0 && { page }), ...(section && { section }), flags,
  };
}

const HEADING_NUMBER = /^(?:(?:\p{Lu}\.?)?\d+(?:\.\d+)*|[IVX]+)(?=\.?\s)/u;

/** The numbers of a fragment, positions counted from its start. The numbers of citation markers and headings are not facts of the text. */
export function fragmentTokens(chars: readonly string[], start: number, end: number, { citations, sections }: TextStructure) {
  const visible = chars.slice(start, end);
  const headings = sections.map((section): Range => [section.start, section.start + (HEADING_NUMBER.exec(slice(chars, section.start, section.start + 16))?.[0].length ?? 0)]);
  for (const [from, to] of [...citations, ...headings]) for (let i = Math.max(from, start); i < Math.min(to, end); i++) visible[i - start] = "\ufffc";
  return numberTokens(visible);
}

export interface SegmentationInput { snapshot: Sha256; text: BlobRef; structure: BlobRef; access: AccessLevel }

/** Segments a stored text and keeps the selectors. The caller records the event together with `snapshot.extracted`. */
export function segmentSnapshot(blobs: BlobStore, input: SegmentationInput, runtime: Runtime = systemRuntime): NewEvent<"fragments.segmented"> {
  if (input.text.class !== "source_text") throw new TypeError("the text of a source has to be stored as source_text");
  const text = blobs.getText(input.text);
  const chars = [...text];
  const fragments = segment(text, blobs.getJson(input.structure) as TextStructure, input.access).map((piece) => ({ id: newUlid(runtime), ...piece }));
  const selectors = fragments.map(({ start, end }): TextQuoteSelector => ({ exact: slice(chars, start, end), prefix: slice(chars, Math.max(0, start - CONTEXT), start), suffix: slice(chars, end, end + CONTEXT) }));
  return {
    type: "fragments.segmented", actor: KERNEL_ACTOR,
    data: { snapshot: input.snapshot, text: input.text.sha256, segmenter: SEGMENTER, selectors: blobs.putJson(selectors, { class: "source_text", sources: input.text.sources }), fragments },
  };
}
