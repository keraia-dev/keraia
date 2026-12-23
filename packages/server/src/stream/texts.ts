// SPDX-License-Identifier: AGPL-3.0-only

// Texts of a frame: clean, and never larger than the room they have. A cut falls between two code points.

import { unboundMarks } from "@keraia/kernel/document";
import type { BlobRef } from "@keraia/schema";
import type { DisplayText, WorkText } from "../contract/index.ts";
import { displayText } from "../text.ts";
import { bytesOf } from "./encode.ts";

/** Longer than a look-alike of a label, so that nothing before the cut is judged by half of what it is. */
const BEYOND = 64;

export interface Shown { text: DisplayText; truncated: boolean }

/** The beginning of a text that has room in `bytes` of a frame. */
export function shown(text: string, bytes: number): Shown {
  // A code unit takes at least one byte, so the rest cannot fit.
  const clean = displayText(text.slice(0, bytes + BEYOND));
  let end = 0;
  for (let used = 0; end < clean.length;) {
    const point = clean.codePointAt(end)!;
    used += bytesOf(point);
    if (used > bytes) break;
    end += point > 0xffff ? 2 : 1;
  }
  return { text: clean.slice(0, end) as DisplayText, truncated: end < clean.length || text.length > bytes + BEYOND };
}

/** For a field that has no neighbour called `truncated`: a cut shows in the text itself. */
export function brief(text: string, bytes = 512): DisplayText {
  const { text: start, truncated } = shown(text, bytes);
  return (truncated ? `${start}…` : start) as DisplayText;
}

/** A list of short texts. If it is too long, the last entry says how many are missing. */
export function briefList(texts: readonly string[], bytes: number): DisplayText[] {
  const listed = texts.slice(0, Math.floor(bytes / 32));
  const each = Math.floor(bytes / Math.max(listed.length, 1)) - 8;
  const all = listed.map((text) => brief(text, each));
  if (listed.length < texts.length) all.push(`… and ${texts.length - listed.length} more` as DisplayText);
  return all;
}

/** Room for `{"start":…,"end":…,"kind":"citation"},`. */
const MARK_BYTES = 64;
/** The linter needs time that grows with the square of the text, so it gets pieces. No quotation goes over a line. */
const PIECE = 1_000;
const LONGEST_PIECE = 4_000;

function pieceFrom(text: string, start: number): string {
  if (text.length - start <= PIECE) return text.slice(start);
  const window = text.slice(start, start + LONGEST_PIECE);
  const line = window.indexOf("\n", PIECE);
  if (line !== -1) return window.slice(0, line + 1);
  if (window.length < LONGEST_PIECE) return window;
  const space = window.lastIndexOf(" ");
  if (space > 0) return window.slice(0, space + 1);
  return /[\ud800-\udbff]$/.test(window) ? window.slice(0, -1) : window;
}

/**
 * Text of the work channel with the marks of the linter. Text and marks share the room: whatever is shown has all its
 * marks, and the cut never leaves a part of something that is marked, because half a number is another number.
 */
export function workText(text: string, bytes: number, blob?: BlobRef): WorkText {
  const { text: clean, truncated: isCut } = shown(text, bytes);
  const marks: WorkText["marks"][number][] = [];
  let [used, units, points, full] = [0, 0, 0, false];
  while (units < clean.length && !full) {
    const piece = pieceFrom(clean, units);
    const found = unboundMarks(piece);
    let [next, at, end] = [0, 0, 0];
    /** Where the piece could end without cutting a mark. */
    let safe = { units: 0, points: 0, marks: 0 };
    for (const character of piece) {
      if (found[next]?.start === at) used += MARK_BYTES;
      used += bytesOf(character.codePointAt(0)!);
      if (used > bytes) break;
      [at, end] = [at + 1, end + character.length];
      if (at >= (found[next]?.end ?? Infinity)) next++;
      if (at <= (found[next]?.start ?? Infinity)) safe = { units: end, points: at, marks: next };
    }
    full = safe.units < piece.length;
    marks.push(...found.slice(0, safe.marks).map(({ start, end: stop, kind }) => ({ start: points + start, end: points + stop, kind })));
    [units, points] = [units + safe.units, points + safe.points];
  }
  const truncated = isCut || full;
  // Traffic with models is never served, so its name would lead nowhere.
  return { channel: "work", verified: false, text: clean.slice(0, units) as DisplayText, marks, truncated, ...(truncated && blob && blob.class !== "model_traffic" && { blob: blob.sha256 }) };
}
