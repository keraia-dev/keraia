// SPDX-License-Identifier: AGPL-3.0-only

// One question to a verifier: a statement and the passages it rests on. Nothing else of the project goes in, so the
// verifier learns neither what the generator thought nor what others have said (AUDIT-01).

import { documentState, tidy } from "@keraia/kernel/document";
import type { BlobRef, SourceId, Ulid } from "@keraia/schema";
import type { Blobs, Journal } from "../ports.ts";

/** In code points. */
export interface Span { readonly start: number; readonly end: number }

export interface Asked {
  readonly statement: string;
  readonly fragments: readonly Ulid[];
}

export interface Passage {
  /** The fragment itself, as code points: only here an anchor counts. */
  readonly text: readonly string[];
  /** What stands beside it: on each side the next paragraph of the text with the headings, figures and tables in between, and its notes. */
  readonly before: string;
  readonly after: string;
  readonly about: readonly (readonly [name: string, value: string])[];
}

export interface Question extends Asked {
  readonly passages: readonly Passage[];
  /** The texts the passages were cut out of. */
  readonly inputs: BlobRef[];
  readonly sources: SourceId[];
}

/** On each side at most. */
const REACH = 3_600;
/** A page number, a running head or a heading is shorter, and what follows a passage stands behind it. */
const PARAGRAPH = 200;
/** How a note, a caption or a link begins: with the mark of the note, with a word and a number, with the address. */
const BESIDE = /^(?:[\p{No}*†‡§¶]+\s?\p{L}|\d{1,3}\p{Lu}|\p{L}+\.?\s?\d|https?:|doi:)/iu;
const blank = (c: string | undefined) => c !== undefined && /\s/u.test(c);

/**
 * Whether this is a paragraph in which the text goes on. Between a passage and the next one there may be the notes of a
 * page, a figure or a table, whose cells have fewer letters than a sentence. A wrong guess shows more, never less.
 */
function isText(paragraph: string): boolean {
  const text = paragraph.trim();
  return text.length >= PARAGRAPH && !BESIDE.test(text) && text.replace(/\P{L}/gu, "").length >= 0.8 * text.replace(/\s/gu, "").length;
}

/** Where the text next to a place begins and ends, looking in one direction: up to the end of the next paragraph of the text, or cut at the far end. */
function neighbour(chars: readonly string[], at: number, step: 1 | -1): Span {
  const next = (i: number) => (step === 1 ? chars[i] : chars[i - 1]);
  while (blank(next(at))) at += step;
  let [end, paragraph] = [at, at];
  while (next(end) !== undefined && Math.abs(end - at) < REACH) {
    if (next(end) === "\n" && /^\s*\n/u.test(around(chars, end, step))) {
      if (isText(chars.slice(Math.min(paragraph, end), Math.max(paragraph, end)).join(""))) break;
      while (blank(next(end))) end += step;
      paragraph = end;
    } else end += step;
  }
  return { start: Math.min(at, end), end: Math.max(at, end) };
}
/** A few characters beyond a line break, to see whether an empty line follows. */
const around = (chars: readonly string[], at: number, step: 1 | -1) => (step === 1 ? chars.slice(at + 1, at + 9) : chars.slice(Math.max(0, at - 9), at - 1).toReversed()).join("");

/** What sends the reader to a note: a small number or a sign behind a word, or a number behind a full stop where the layout is lost. */
const MARKS = /(?<=[\p{L}\p{N}.,;:)\]”"’])(?:[⁰¹²³⁴-⁹]{1,2}|[*∗†‡§¶]{1,2})|(?<=\p{L}[)\]”"’]*[.,;:][)\]”"’]*)\d{1,2}(?=\s|$)/gu;
/** Notes stand at the foot of the page. A mark that has none on it sends to the end of the text. */
const [PAGE, NOTE] = [8_000, 600];

/** The notes that a passage sends to: there authors say what weakens a sentence. Whatever else begins with the same mark is shown as well. */
function notesOf(chars: readonly string[], { start, end }: Span): Span[] {
  const marks = new Set(chars.slice(start, end).join("").match(MARKS));
  if (marks.size === 0) return [];
  const page = chars.slice(end, end + PAGE).join("");
  return [...marks].flatMap((mark) => {
    // A plain number has to begin a paragraph, or every number in a table would do.
    const found = (/^\d/.test(mark) ? new RegExp(`(?<=^\\s*|\\n\\s*\\n\\s*)${mark}(?=\\p{Lu}[^.]).*`, "u") : new RegExp(`(?<=^|\\s)${mark.replace(/\*/g, "\\*")}(?=\\s?(?:\\p{L}|https?:)).*`, "u")).exec(page);
    if (!found) return [];
    const at = end + [...page.slice(0, found.index)].length;
    let stop = at;
    while (stop < chars.length && stop - at < NOTE && !(chars[stop] === "\n" && /^\s*\n/u.test(around(chars, stop, 1)))) stop += 1;
    return [{ start: at, end: stop }];
  });
}

/** What a passage is shown with. */
export function contextOf(chars: readonly string[], passage: Span): { before: Span; after: Span; /** Those that do not stand in `after`. */ notes: Span[] } {
  const after = neighbour(chars, passage.end, 1);
  return { before: neighbour(chars, passage.start, -1), after, notes: notesOf(chars, passage).filter(({ end }) => end > after.end) };
}

/** The same as text. */
export function beside(chars: readonly string[], passage: Span): Pick<Passage, "before" | "after"> {
  const { before, after, notes } = contextOf(chars, passage);
  const cut = (span: Span) => chars.slice(span.start, span.end).join("").trim();
  return { before: cut(before), after: [after, ...notes].map(cut).filter((text) => text !== "").join("\n\n[…]\n\n") };
}

/** Texts of blobs as code points. Several questions share a paper, so each is read once. */
export class Texts {
  readonly #blobs: Pick<Blobs, "read">;
  readonly #known = new Map<string, Promise<readonly string[]>>();

  constructor(blobs: Pick<Blobs, "read">) {
    this.#blobs = blobs;
  }

  of(blob: BlobRef): Promise<readonly string[]> {
    let found = this.#known.get(blob.sha256);
    if (!found) {
      this.#known.set(blob.sha256, (found = this.#blobs.read(blob).then((bytes) => [...new TextDecoder().decode(bytes)])));
      // The papers of the last questions, not those of a whole review.
      if (this.#known.size > 16) this.#known.delete(this.#known.keys().next().value!);
    }
    return found;
  }
}

const ACCESS = { full_text: "full text", abstract: "abstract only", metadata: "bibliographic record only" } as const;

/** Reads what a question shows. `undefined` if a text is not there. */
export async function compose({ journal }: { journal: Pick<Journal, "read"> }, texts: Texts, { statement, fragments }: Asked): Promise<Question | undefined> {
  const facts = journal.read((state) => {
    const { fragments: known, sources } = state.of(documentState);
    return fragments.map((id) => {
      const { record, facts: { source, access }, refs } = known.get(id)!;
      return { record, source, access, text: refs?.text, csl: sources.get(source)?.csl };
    });
  });
  const passages: Passage[] = [];
  const inputs = new Map<string, BlobRef>();
  for (const { record: { start, end, section }, access, text, csl } of facts) {
    if (!text) return undefined;
    inputs.set(text.sha256, text);
    const chars = await texts.of(text);
    const { title, year } = csl ? workOf(JSON.parse((await texts.of(csl)).join(""))) : {};
    const about = [["Title", title], ["Year", year], ["Section", section?.label], ["Read as", ACCESS[access]]].filter((entry): entry is [string, string] => Boolean(entry[1]));
    passages.push({ text: chars.slice(start, end), ...beside(chars, { start, end }), about });
  }
  const sources = new Set(facts.flatMap(({ source, text }) => [source, ...(text?.class === "source_text" ? text.sources : [])]));
  return { statement, fragments, passages, inputs: [...inputs.values()], sources: [...sources] };
}

/** The record comes from a registry, so its shape is not trusted. */
function workOf(csl: { title?: unknown; issued?: { "date-parts"?: unknown[][] } } | null): { title?: string; year?: string } {
  const year = csl?.issued?.["date-parts"]?.[0]?.[0];
  return { ...(typeof csl?.title === "string" && { title: tidy(csl.title) }), ...(/^\d{4}$/.test(String(year)) && { year: String(year) }) };
}
