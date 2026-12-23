// SPDX-License-Identifier: AGPL-3.0-only

import { refuse } from "../codes.ts";
import { RefusalWithHeaders } from "./answers.ts";
import { type Operation, type Param, type Schema, contract } from "../contract/index.ts";
import type { Clock, Refusal } from "../ports/index.ts";

const invalid = (path: string, problem: string) => refuse("invalid_request", { fields: [{ path, problem }] });

/** The parameters of a request, each decoded once and checked. Unknown and repeated ones are errors, as in a body. */
export function decodeParams(operation: Operation, segments: Readonly<Record<string, string>>, query: string): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  // URLSearchParams would put U+FFFD in the place of what it cannot decode.
  if (decodeText(query) === undefined) throw invalid("", "the query string is not UTF-8 in percent-encoding");
  const sent = Map.groupBy(new URLSearchParams(query), ([name]) => name);
  for (const param of operation.params) {
    if (param.in === "path") {
      const text = decodeText(segments[param.name]!);
      // An ID that cannot exist gets the answer of one that does not. `getCommand` has no such answer: it knows about every key.
      if (text === undefined || contract.problems(param.schema, text).length > 0) throw "not_found" in operation.errors ? refuse("not_found") : invalid(param.name, "does not have the required form");
      params[param.name] = text;
      continue;
    }
    const values = sent.get(param.name)?.map(([, value]) => value) ?? [];
    sent.delete(param.name);
    if (values.length > 1) throw invalid(param.name, "is given more than once");
    if (values.length === 1) params[param.name] = decodeValue(param, values[0]!);
    else if (param.required) throw invalid(param.name, "is missing");
    else if ("default" in param.schema) params[param.name] = param.schema.default;
  }
  const [unknown] = sent.keys();
  if (unknown !== undefined) throw invalid(unknown.slice(0, 40), "is not a parameter of this operation");
  return params;
}

function decodeText(text: string): string | undefined {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}

function decodeValue({ name, schema }: Param, text: string): unknown {
  const value = convert(schema, text);
  const [problem] = contract.problems(schema, value);
  if (!problem) return value;
  throw namesCursor(schema) ? refuse("invalid_cursor") : invalid(name, problem.problem);
}

const namesCursor = (schema: Schema): boolean => schema.$ref === "Cursor" || (schema.oneOf ?? []).some(namesCursor);

function convert(schema: Schema, text: string): unknown {
  const { type } = schema.$ref ? contract.resolve(schema.$ref) : schema;
  if (type === "integer" && /^(0|[1-9][0-9]{0,15})$/.test(text)) return Number(text);
  if (type === "boolean" && (text === "true" || text === "false")) return text === "true";
  return text;
}

export interface ReadOptions {
  readonly maxBytes: number;
  readonly withinMs: number;
  readonly clock: Clock;
  /** Fires when the server stops: it does not wait for a body that may never end. */
  readonly leaving: AbortSignal;
}

/**
 * Reads the whole body before anything acts on it. What is too large is read to its end as well and thrown away: a client
 * that is still sending when the connection closes loses the answer, and would not learn why. Bun ends a body that goes on
 * for too long, and `withinMs` one that takes too long.
 */
export async function readBody(request: Request, { maxBytes, withinMs, clock, leaving }: ReadOptions): Promise<Uint8Array> {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  let why: Refusal | undefined;
  let isOver = false;
  const giveUp = (reason: Refusal) => {
    why = new RefusalWithHeaders(why ?? reason, { Connection: "close" });
    isOver = true;
    // Ends the read below. It fails if the connection has ended before.
    reader.cancel().catch(() => {});
  };
  const stop = () => giveUp(refuse("stopping"));
  const cancel = clock.after(withinMs, async () => {
    // A machine that slept wakes up with this timer, although the rest of the body may be there.
    await clock.turn();
    giveUp(invalid("", "did not arrive in time"));
  });
  leaving.addEventListener("abort", stop, { once: true });
  try {
    const parts: Uint8Array[] = [];
    for (let size = 0; ;) {
      // The client has gone, or its chunks make no sense. Nobody will read the answer, and it is no fault of ours.
      const { done, value } = await reader.read().catch(() => { throw why ?? invalid("", "was cut off"); });
      if (why && (done || isOver)) throw why;
      if (done) return Buffer.concat(parts);
      size += value.length;
      if (size <= maxBytes) parts.push(value);
      else if (!why) {
        parts.length = 0;
        why = refuse("payload_too_large", { limit: maxBytes });
      }
    }
  } finally {
    cancel();
    leaving.removeEventListener("abort", stop);
  }
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const [QUOTE, BACKSLASH, COLON, MINUS, ZERO, NINE] = [...'"\\:-09'].map((char) => char.charCodeAt(0)) as [number, number, number, number, number, number];
const NUMBER = /-?[\d.eE+-]+/y;
/** The contract has integers only. Written like this they survive JSON.parse exactly, if they are not too large. */
const INTEGER = /^-?\d{1,16}(?:\.0+)?$/;

/** What JSON.parse does not tell. For valid JSON only: there a colon outside of a string follows a key, and a digit begins a number. */
function inspect(text: string): { keys: number; exact: boolean } {
  let [keys, exact] = [0, true];
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    if (code === QUOTE) for (at++; text.charCodeAt(at) !== QUOTE; at++) at += text.charCodeAt(at) === BACKSLASH ? 1 : 0;
    else if (code === COLON) keys++;
    else if (code === MINUS || (code >= ZERO && code <= NINE)) {
      NUMBER.lastIndex = at;
      const [number] = NUMBER.exec(text)!;
      at += number.length - 1;
      exact &&= INTEGER.test(number) && Number.isSafeInteger(Number(number));
    }
  }
  return { keys, exact };
}

/** JSON that has one meaning only: valid UTF-8 without a BOM, no repeated key, no half characters, no rounded number, limited depth. */
export function parseBody(bytes: Uint8Array, maxDepth: number): unknown {
  let text: string;
  let value: unknown;
  try {
    text = decoder.decode(bytes);
    value = JSON.parse(text);
  } catch {
    throw invalid("", "is not JSON in UTF-8");
  }
  let keys = 0;
  const visit = (node: unknown, depth: number): void => {
    if (typeof node === "string" && !node.isWellFormed()) throw invalid("", "contains half a surrogate pair");
    if (typeof node !== "object" || node === null) return;
    if (depth > maxDepth) throw invalid("", `is nested deeper than ${maxDepth} levels`);
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    for (const [key, member] of Object.entries(node)) {
      keys++;
      visit(key, depth);
      visit(member, depth + 1);
    }
  };
  visit(value, 1);
  const written = inspect(text);
  // JSON.parse keeps the last of two equal keys. Then the text has more keys than the value.
  if (written.keys !== keys) throw invalid("", "repeats a field");
  if (!written.exact) throw invalid("", "contains a number that is too large or no integer");
  return value;
}
