// SPDX-License-Identifier: AGPL-3.0-only
import width from "string-width";

export { width };

type Kind = "display" | "verbatim" | "trusted";
type Policy = { replaced: readonly string[]; statusGlyphs: readonly string[]; statusWords: readonly string[] };

// Launch errors and health responses arrive before capabilities.
const controls = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u034f\u061c\u115f-\u1160\u17b4\u17b5\u180e\u200b\u200e\u200f\u2028-\u202e\u2060\u2066-\u2069\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e007f}]/u;
const glyphs = /[\u2611\u2612\u2705\u2713-\u2718\u274c\u274e\u{1f5f8}]/u;
const labels = ["verified", "rejected", "unverified", "accepted unverified", "authorial", "pending"];

function ranges(entries: readonly string[]) {
  const points: string[] = [];
  for (const entry of entries) {
    const match = /^U\+([0-9a-f]{1,6})(?:\.\.U\+([0-9a-f]{1,6}))?$/i.exec(entry);
    if (!match) continue;
    const first = parseInt(match[1]!, 16);
    const last = parseInt(match[2] ?? match[1]!, 16);
    if (first <= last && last <= 0x10ffff) {
      points.push("\\u{" + match[1] + "}" + (match[2] ? "-\\u{" + match[2] + "}" : ""));
    }
  }
  return new RegExp("[" + points.join("") + "]", "u");
}

function policy({ replaced, statusGlyphs, statusWords }: Policy) {
  const names = [...new Set([...labels, ...statusWords])].filter(Boolean).map(word => word.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&"));
  return {
    replaced: ranges(replaced),
    glyphs: ranges(statusGlyphs),
    imitation: new RegExp("(?:" + names.join("|") + ")\\s*\\[[DMH]\\]", "giu"),
  };
}

let active = policy({ replaced: [], statusGlyphs: [], statusWords: [] });
export function setTextPolicy(text: Policy) {
  active = policy(text);
}

function sanitize(value: string, kind: Kind, multiline: boolean, offsets?: number[]) {
  const brackets = new Set<number>();
  if (kind !== "trusted" && value.includes("[")) {
    for (const match of value.matchAll(active.imitation)) {
      const end = match.index + match[0].length;
      brackets.add(end - 3).add(end - 1);
    }
  }
  let result = "";
  let index = 0;
  for (const character of value) {
    offsets?.push(result.length);
    if (controls.test(character) || active.replaced.test(character) ||
        (kind !== "trusted" && (glyphs.test(character) || active.glyphs.test(character)))) {
      result += kind === "verbatim" ? "‹U+" + character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0") + "›" : "�";
    } else if (brackets.has(index)) {
      result += kind === "verbatim" ? "‹" + character + "›" : "�";
    } else if (character === "\t") result += multiline ? "    " : " ";
    else if (character === "\n" && !multiline) result += " ";
    else result += character;
    index += character.length;
  }
  offsets?.push(result.length);
  return result;
}

/** Clean after joining foreign segments. Only client labels and kernel marks may use trusted. */
export function clean(value: string, kind: Kind = "display", multiline = false): string {
  return sanitize(value, kind, multiline);
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function cut(text: string, columns: number): string {
  if (columns < 1) return "";
  if (width(text) <= columns) return text;
  for (const { segment, index } of graphemes.segment(text)) {
    columns -= width(segment);
    if (columns < 0) return text.slice(0, index);
  }
  return text;
}

// Keep offsets into the cleaned string for underlining. A soft break consumes one space.
function lines(text: string, columns: number): [number, number][] {
  if (columns < 1) return [[0, 0]];
  const rows: [number, number][] = [];
  let start = 0, space = -1, used = 0, before = 0;
  for (const { segment, index } of graphemes.segment(text)) {
    if (segment === "\n") {
      rows.push([start, index]);
      start = index + 1;
      used = 0;
      continue;
    }
    if (segment === " " && index > start) {
      space = index;
      before = used + 1;
    }
    used += segment.length===1 && segment.charCodeAt(0)>=32 && segment.charCodeAt(0)<127 ? 1 : width(segment);
    if (used <= columns || index === start) continue;
    if (space > start) {
      rows.push([start, space]);
      start = space + 1;
      used -= before;
    } else {
      rows.push([start, index]);
      start = index;
      used = width(segment);
    }
  }
  if (start < text.length || !text || text.endsWith("\n")) rows.push([start, text.length]);
  return rows;
}

export function wrap(text: string, columns: number): string[] {
  return lines(text, columns).map(([start, end]) => text.slice(start, end));
}

type Mark = { start: number; end: number };
type Span = { text: string; marked: boolean };

/** API ranges count code points before expansion. Style whole graphemes even for partial matches. */
export function markedLines(value: string, marks: readonly Mark[], columns: number, kind: "display" | "verbatim" = "display"): Span[][] {
  if(!marks.length) return wrap(clean(value,kind,true),columns).map(text=>[{text,marked:false}]);
  const offsets: number[] = [];
  const text = sanitize(value, kind, true, offsets);
  const flags = new Uint8Array(text.length);
  for (const { start, end } of marks) {
    if (offsets[start] !== undefined && offsets[end] !== undefined) flags.fill(1, offsets[start], offsets[end]);
  }
  return lines(text, columns).map(([start, end]) => {
    const spans: Span[] = [];
    for (const { segment, index } of graphemes.segment(text.slice(start, end))) {
      const marked = flags.subarray(start + index, start + index + segment.length).includes(1);
      const last = spans.at(-1);
      if (last && last.marked === marked) last.text += segment;
      else spans.push({ text: segment, marked });
    }
    return spans;
  });
}
