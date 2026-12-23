// SPDX-License-Identifier: AGPL-3.0-only

// The claim channel (spec 6.4): one claim per line. The grammar is in CM.md. Strict on purpose: a
// line that is not exactly of this form is refused with an explanation, never repaired by a guess.

import type { Anchor, CheckReason, ClaimKind, Handle, HandlePrefix } from "@keraia/schema";
import { WHITESPACE, isSpace, visible } from "./fold.ts";
import { slice, tidy, trimmed } from "./text.ts";

export const CM_VERSION = "cm@1";

export type ParsedNode =
  | { t: "text"; s: string }
  | { t: "cite" | "quote"; handle: Handle; anchor?: Anchor }
  | { t: "value"; handle: Handle; anchor: { exact: string }; within?: Anchor };

export interface ParsedLine {
  kind: ClaimKind;
  content: ParsedNode[];
  traces: Handle[];
  premises: Handle[];
}
export type Parsed = { ok: true; line: ParsedLine } | { ok: false; reason: CheckReason; detail: string };

export interface BodyLine {
  text: string;
  paragraph: number;
  ord: number;
  /** Position in the body as the author counts lines, from 1. */
  number: number;
}

export function parseBody(body: string): BodyLine[] {
  const lines: BodyLine[] = [];
  let paragraph = -1;
  let ord = 0;
  let open = false;
  body.split(/\r?\n/).forEach((text, index) => {
    if (tidy(text) === "") { open = false; return; }
    if (!open) { paragraph++; ord = 0; open = true; }
    lines.push({ text, paragraph, ord: ord++, number: index + 1 });
  });
  return lines;
}

/** Far above any sentence; keeps the patterns of the linters away from texts made to slow them down. */
const LONGEST_LINE = 5000;

class Refusal extends Error {
  readonly reason: CheckReason;
  constructor(reason: CheckReason, detail: string) {
    super(detail);
    this.reason = reason;
  }
}
const refuse = (reason: CheckReason, detail: string): never => { throw new Refusal(reason, detail); };

const HANDLE = "[0-9a-hjkmnp-tv-z]{5}";
const TAG = /^\{(q|p|a|n|i)(?: ([^{}]*))?\}(?= |$)/;
const KINDS: Record<string, ClaimKind> = { q: "quote", p: "paraphrase", a: "authorial", n: "absence", i: "inference" };

export function parseLine(source: string): Parsed {
  try {
    return { ok: true, line: parse(source) };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.reason, detail: error.message };
    throw error;
  }
}

function parse(source: string): ParsedLine {
  if (!source.isWellFormed()) refuse("malformed_line", "The line contains half of a surrogate pair.");
  if (/[\r\n]/.test(source)) refuse("malformed_line", "A claim is a single line.");
  const chars = [...source];
  if (chars.length > LONGEST_LINE) refuse("malformed_line", `A claim is one statement; this line has ${chars.length} characters.`);
  let text = slice(chars, ...trimmed(chars));

  const tag = TAG.exec(text);
  if (!tag && text.startsWith("{")) refuse("malformed_line", "A line that begins with { needs one of the tags {q}, {p}, {a}, {n q:…} or {i c:…}, followed by a space.");
  if (tag) text = text.slice(tag[0].length + 1);
  const [name, list] = [tag?.[1], tag?.[2]];
  const traces = name === "n" ? handles("q", list, "missing_trace") : [];
  const premises = name === "i" ? handles("c", list, "missing_premise") : [];
  if (list !== undefined && name !== "n" && name !== "i") refuse("malformed_line", `The tag {${name}} takes no handles.`);

  const content = parseContent(text);
  const markers = content.filter((node) => node.t !== "text");
  const kind = tag ? KINDS[name!]! : markers.length > 0 ? "paraphrase" : "authorial";
  if (!content.some((node) => node.t === "text" && /[\p{L}\p{N}]/u.test(node.s)) && kind !== "quote") refuse("malformed_line", "The line says nothing in words.");

  if (kind === "paraphrase" && markers.length === 0) refuse("wrong_markers", "A paraphrase needs at least one marker [[e:…]].");
  if ((kind === "authorial" || kind === "absence" || kind === "inference") && markers.length > 0) refuse("wrong_markers", `Markers are not allowed here: ${kind === "inference" ? "the evidence belongs to the premises" : "this kind of claim has no evidence"}.`);
  if (kind === "quote") {
    const [marker] = markers;
    if (markers.length !== 1 || marker!.t !== "cite") return refuse("wrong_markers", "A quotation has exactly one marker, and it is not a value marker.");
    if (!marker!.anchor) refuse("missing_anchor", "The marker of a quotation needs an anchor: the exact words of the fragment to quote.");
    marker!.t = "quote";
  }
  return { kind, content, traces, premises };
}

function handles(prefix: HandlePrefix, list: string | undefined, missing: CheckReason): Handle[] {
  if (!list) return refuse(missing, prefix === "q" ? "Name the searches: {n q:…}." : "Name the premises: {i c:…,c:…}.");
  return [...new Set(list.split(",").map((handle) => readHandle(handle, prefix)))];
}

function readHandle(text: string, prefix: HandlePrefix): Handle {
  if (!new RegExp(`^[seqc]:${HANDLE}$`).test(text)) refuse("malformed_line", `${JSON.stringify(text)} is not a handle. Copy handles exactly as they were issued, separated by commas without spaces.`);
  if (!text.startsWith(prefix)) refuse("wrong_handle_kind", `${text} cannot stand here; a handle that begins with ${prefix}: is needed.`);
  return text as Handle;
}

const QUOTED = '"((?:[^"\\\\]|\\\\"|\\\\(?!"))*)"';
const ELLIPSIS = `[${WHITESPACE.join("")}]*(?:…|\\.\\.\\.)[${WHITESPACE.join("")}]*`;
const MARKER = new RegExp(`\\[\\[([^ "\\]]*)(?: (= )?${QUOTED}(?:${ELLIPSIS}${QUOTED})?(?: in ${QUOTED}(?:${ELLIPSIS}${QUOTED})?)?)?\\]\\]`, "y");
const HELP = 'Write [[e:xxxxx]], [[e:xxxxx "exact words"]], [[e:xxxxx "first words" … "last words"]], [[e:xxxxx = "number"]] or [[e:xxxxx = "number" in "exact words"]], with straight quotation marks.';

function parseContent(text: string): ParsedNode[] {
  const nodes: ParsedNode[] = [];
  const addText = (s: string) => {
    if (s.includes("]]")) refuse("malformed_line", `]] without a marker before it. ${HELP}`);
    const chars = [...s.normalize("NFC")];
    if (s) nodes.push({ t: "text", s: visible(chars).map((i) => chars[i]).join("") });
  };
  for (let from = 0; ;) {
    const open = text.indexOf("[[", from);
    if (open < 0) { addText(text.slice(from)); return nodes; }
    addText(text.slice(from, open));
    MARKER.lastIndex = open;
    const match = MARKER.exec(text);
    if (!match) return refuse("malformed_line", `The marker ${JSON.stringify(text.slice(open, open + 40))} is malformed. ${HELP}`);
    const [whole, name, equals, first, second, within, withinEnd] = match;
    const handle = readHandle(name!, "e");
    if (equals) {
      if (second !== undefined) refuse("malformed_line", `A value is one number. ${HELP}`);
      nodes.push({ t: "value", handle, anchor: { exact: unquote(first!) }, ...(within !== undefined && { within: anchorOf(within, withinEnd) }) });
    } else {
      if (within !== undefined) refuse("malformed_line", `"in" belongs to a value marker. ${HELP}`);
      nodes.push({ t: "cite", handle, ...(first !== undefined && { anchor: anchorOf(first, second) }) });
    }
    from = open + whole.length;
  }
}

const anchorOf = (first: string, last: string | undefined): Anchor => (last === undefined ? { exact: unquote(first) } : { start: unquote(first), end: unquote(last) });

function unquote(quoted: string): string {
  const text = quoted.replaceAll('\\"', '"');
  if ([...text].every(isSpace)) refuse("malformed_line", "An anchor cannot be empty.");
  return text;
}
