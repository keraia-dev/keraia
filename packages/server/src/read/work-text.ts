// SPDX-License-Identifier: AGPL-3.0-only

import { unboundMarks } from "@keraia/kernel/document";
import type { BlobName, TextMark, WorkText } from "../contract/index.ts";
import { displayText } from "../text.ts";

/** The linter needs time that grows with the square of a text, so it gets it in pieces that end with a line. */
const PIECE = 1_000;
const LONGEST_PIECE = 4_000;

const pointsIn = (text: string): number => {
  let points = 0;
  for (const _ of text) points++;
  return points;
};

/** At most `bytes` of UTF-8, cut between two code points. */
export function startOf(text: string, bytes: number): string {
  if (Buffer.byteLength(text) <= bytes) return text;
  const start = Buffer.from(text.slice(0, bytes)).subarray(0, bytes);
  let end = start.length;
  while (end > 0 && (start[end - 1]! & 0xc0) === 0x80) end--;
  // `end` is now behind the first byte of the last character, which may be incomplete.
  const lead = end > 0 ? start[end - 1]! : 0;
  const size = lead < 0x80 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
  return start.subarray(0, end - 1 + size <= start.length ? end - 1 + size : end - 1).toString();
}

function marksIn(text: string): TextMark[] {
  const marks: TextMark[] = [];
  for (let at = 0, points = 0; at < text.length;) {
    let end = Math.min(text.length, at + LONGEST_PIECE);
    if (end - at > PIECE) {
      const line = text.indexOf("\n", at + PIECE);
      if (line !== -1 && line < end) end = line + 1;
      else if (end < text.length) end = Math.max(text.lastIndexOf(" ", end) + 1, at + PIECE);
      if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1]!)) end--;
    }
    const piece = text.slice(at, end);
    marks.push(...unboundMarks(piece).map(({ start, end, kind }) => ({ start: start + points, end: end + points, kind })));
    points += pointsIn(piece);
    at = end;
  }
  return marks;
}

/** Text of the agent. `blob` names the whole of it, for a text that is longer than `bytes`. */
export function workText(text: string, bytes: number, blob?: BlobName): WorkText {
  const start = startOf(text, bytes);
  const truncated = start.length < text.length;
  return { channel: "work", verified: false, text: displayText(start), marks: marksIn(start), truncated, ...(truncated && blob && { blob }) };
}
